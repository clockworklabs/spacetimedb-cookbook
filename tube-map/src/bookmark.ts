// The train or station being looked at, kept in the address bar after the
// "#" so that it can be bookmarked or sent to someone:
//
//   #station/940GZZLUKSX
//   #train/northern/070
//
// A station's id is TfL's and lasts. A train's is its line and the number it
// is running under today, which TfL hands out again, so a bookmarked train is
// really "whichever train is number 070 on the Northern line just now".

export type Selection = { kind: "train" | "station"; id: string };

export function toHash(selection: Selection | undefined): string {
  if (!selection) return "";
  const id = selection.id.split("/").map(encodeURIComponent).join("/");
  return `#${selection.kind}/${id}`;
}

export function fromHash(hash: string): Selection | undefined {
  const match = /^#(train|station)\/(.+)$/.exec(hash);
  if (!match) return undefined;
  try {
    const id = match[2].split("/").map(decodeURIComponent).join("/");
    return { kind: match[1] as Selection["kind"], id };
  } catch {
    return undefined; // Not something we wrote.
  }
}
