import { useEffect, useRef, useState } from "react";
import { useSpacetimeDB, useTable } from "spacetimedb/react";
import type { Identity } from "spacetimedb";
import { VoipClient, voipPacketQuery } from "@pogly/spacetimedb-voip-client";
import { tables, type DbConnection } from "./module_bindings";
import type { Match, User } from "./module_bindings/types";
import { displayName, sameIdentity } from "./game";

// Voice chat for one match, through the voip submodule. The players (and the
// commentator agent) can talk; anyone else can listen in. The server decides
// who may speak; this panel opens the mic and speakers, which needs a click.

type Props = { match: Match; users: readonly User[] };

type Packet = Parameters<VoipClient["receive"]>[0];

// Who this listener has muted for themselves, by identity, so it survives a
// reload and the speaker rejoining (which gives them a new peer id).
const SILENCED_KEY = "voice/muted-for-me";

function loadSilenced(): ReadonlySet<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SILENCED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

export function VoicePanel({ match, users }: Props) {
  const { identity: me, getConnection } = useSpacetimeDB();
  const conn = getConnection() as DbConnection | null;
  const [rooms] = useTable(tables.voip.room);
  const [peers] = useTable(tables.voip.peer);

  const room = rooms.find((r) => r.name === `match-${match.id}`);
  const myPeer = peers.find((p) => sameIdentity(p.identity, me));
  const inRoom = peers.filter((p) => room && p.roomId === room.id && p.online);
  const seated = [match.createdBy, match.white, match.black].some((who) =>
    sameIdentity(who, me),
  );

  const [silenced, setSilenced] = useState(loadSilenced);
  const isSilenced = (who: Identity) => silenced.has(who.toHexString());
  // The peer ids we're dropping packets for, read by the packet callback.
  const silencedIds = useRef<ReadonlySet<number>>(new Set());
  silencedIds.current = new Set(
    peers.filter((p) => isSilenced(p.identity)).map((p) => p.id),
  );

  const voip = useRef<VoipClient | null>(null);
  const subscription = useRef<{ unsubscribe(): void } | null>(null);
  // One stable callback, so removeOnInsert can find it again. Muted speakers'
  // packets never reach the decoder: setVolume would be forgotten whenever
  // the library drops a speaker who has gone quiet.
  const onPacket = useRef((_ctx: unknown, p: Packet) => {
    if (!silencedIds.current.has(p.speaker)) voip.current?.receive(p);
  }).current;

  const [on, setOn] = useState(false);
  const [muted, setMuted] = useState(false);
  const [sending, setSending] = useState(false);
  const [micDb, setMicDb] = useState(-100);
  const [talking, setTalking] = useState<ReadonlySet<number>>(new Set());
  // Why we're listening only, if we are. The other side can't tell, so say.
  const [micProblem, setMicProblem] = useState<string>();

  // Leaving the match turns everything off.
  useEffect(() => () => void stop(), []);

  async function start() {
    if (!conn || !myPeer) return;
    await conn.reducers.joinVoice({ matchId: match.id });

    const v = new VoipClient({
      send: (seq, flags, data) => conn.reducers.voip.send({ seq, flags, data }),
    });
    v.onTalking = (speaker, isTalking) =>
      setTalking((prev) => {
        const next = new Set(prev);
        if (isTalking) next.add(speaker);
        else next.delete(speaker);
        return next;
      });
    v.onSending = setSending;
    v.onMicLevel = setMicDb;
    voip.current = v;

    // The server already limits packets to our room; this drops our own echo.
    conn.db.voip.packet.onInsert(onPacket);
    subscription.current = conn
      .subscriptionBuilder()
      .subscribe([voipPacketQuery(myPeer.id, "voip.packet")]);

    if (seated) await openMic(v);
    else await v.resume();
    setOn(true);
  }

  /** Try the mic; if it fails, keep listening, but say why. */
  async function openMic(v: VoipClient) {
    const problem = await encoderProblem();
    if (problem) {
      setMicProblem(problem);
      return v.resume();
    }
    try {
      await v.start();
      setMicProblem(undefined);
    } catch (e) {
      setMicProblem(describeMicError(e));
      await v.resume();
    }
  }

  async function stop() {
    const c = getConnection() as DbConnection | null;
    c?.db.voip.packet.removeOnInsert(onPacket);
    try {
      subscription.current?.unsubscribe();
    } catch {
      // Already ended.
    }
    subscription.current = null;
    await voip.current?.destroy();
    voip.current = null;
    if (c?.isActive) void c.reducers.voip.leave({}).catch(() => {});
    setOn(false);
    setTalking(new Set());
    setSending(false);
    setMicProblem(undefined);
  }

  /** Mute or unmute someone else, for this listener only. */
  function toggleSilenced(speaker: number, who: Identity) {
    const hex = who.toHexString();
    const next = new Set(silenced);
    if (next.has(hex)) {
      next.delete(hex);
    } else {
      next.add(hex);
      // Cut them off now, rather than letting buffered audio play out.
      voip.current?.removeSpeaker(speaker);
      setTalking((prev) => {
        const without = new Set(prev);
        without.delete(speaker);
        return without;
      });
    }
    localStorage.setItem(SILENCED_KEY, JSON.stringify([...next]));
    setSilenced(next);
  }

  function toggleMute() {
    voip.current?.setMuted(!muted);
    void conn?.reducers.voip.setMuted({ muted: !muted });
    setMuted(!muted);
  }

  const isTalking = (id: number, who: Identity) =>
    talking.has(id) || (sameIdentity(who, me) && sending);

  return (
    <section className="voice">
      <h3>Voice</h3>
      <ul className="peers">
        {inRoom.length === 0 && (
          <li className="empty">Nobody is on voice yet.</li>
        )}
        {inRoom.map((p) => {
          const name = displayName(users, p.identity);
          const isMe = sameIdentity(p.identity, me);
          const mutedForMe = !isMe && isSilenced(p.identity);
          // Your own row mutes your mic, which everyone sees. Anyone else's
          // mutes them for you alone. Listeners can't speak, so need neither.
          const toggle = isMe
            ? on &&
              seated &&
              !micProblem && (
                <button
                  className="peer-toggle"
                  aria-pressed={muted}
                  aria-label={muted ? "Unmute your mic" : "Mute your mic"}
                  onClick={toggleMute}
                >
                  {muted ? "Unmute" : "Mute"}
                </button>
              )
            : !p.serverMuted && (
                <button
                  className="peer-toggle"
                  aria-pressed={mutedForMe}
                  aria-label={mutedForMe ? `Unmute ${name}` : `Mute ${name}`}
                  onClick={() => toggleSilenced(p.id, p.identity)}
                >
                  {mutedForMe ? "Unmute" : "Mute"}
                </button>
              );
          return (
            <li
              key={p.id}
              className={[
                isTalking(p.id, p.identity) && "talking",
                mutedForMe && "silenced",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span className="tally" aria-hidden="true" />
              <span className="peer-name">{name}</span>
              {isMe && <span className="muted">You</span>}
              {mutedForMe ? (
                <span className="muted">Muted for you</span>
              ) : (
                (p.muted || p.serverMuted) && (
                  <span className="muted">
                    {p.serverMuted ? "Listening" : "Muted"}
                  </span>
                )
              )}
              {toggle}
            </li>
          );
        })}
      </ul>
      <div className="voice-actions">
        {!on ? (
          <button disabled={!myPeer} onClick={() => void start()}>
            {seated ? "Join voice" : "Listen in"}
          </button>
        ) : (
          <>
            {seated && micProblem && (
              <button
                className="secondary"
                onClick={() => voip.current && void openMic(voip.current)}
              >
                Try mic again
              </button>
            )}
            <button className="secondary" onClick={() => void stop()}>
              Leave voice
            </button>
          </>
        )}
      </div>
      {on && micProblem && (
        <p className="error">
          Listening only: others can't hear you. {micProblem}
        </p>
      )}
      {on && seated && !micProblem && !muted && <Meter db={micDb} />}
    </section>
  );
}

const SEGMENTS = 20;

/** Your mic level, as a row of segments; the top few light red. */
function Meter({ db }: { db: number }) {
  const level = Math.max(0, Math.min(1, (db + 70) / 60));
  const lit = Math.round(level * SEGMENTS);
  return (
    <div className="meter" title="Your microphone level" aria-hidden="true">
      {Array.from({ length: SEGMENTS }, (_, i) => (
        <span
          key={i}
          className={[i < lit && "lit", i >= SEGMENTS - 4 && "hot"]
            .filter(Boolean)
            .join(" ")}
        />
      ))}
    </div>
  );
}

/** WebCodecs' audio encoder: newer than this TypeScript's DOM types. */
type AudioEncoderClass = {
  isConfigSupported(config: {
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
    bitrate: number;
  }): Promise<{ supported?: boolean }>;
};

/** Undefined if this browser can encode Opus voice; otherwise why not. */
async function encoderProblem(): Promise<string | undefined> {
  const { AudioEncoder } = globalThis as { AudioEncoder?: AudioEncoderClass };
  if (!AudioEncoder) {
    return "This browser can't encode voice (no WebCodecs). Try Chrome or Edge.";
  }
  try {
    const { supported } = await AudioEncoder.isConfigSupported({
      codec: "opus",
      sampleRate: 48000,
      numberOfChannels: 1,
      bitrate: 24000,
    });
    return supported
      ? undefined
      : "This browser can't encode Opus voice. Try Chrome or Edge.";
  } catch (e) {
    return `This browser can't encode Opus voice (${e instanceof Error ? e.message : e}).`;
  }
}

function describeMicError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError")
    return "Microphone permission was blocked. Allow it from the address bar, then try again.";
  if (name === "NotFoundError") return "No microphone was found.";
  if (name === "NotReadableError")
    return "The microphone is in use by another app.";
  return `The microphone failed to start: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`;
}
