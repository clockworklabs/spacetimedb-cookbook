// Colours as numbers. They are written as on the web ("#dc241f"), which is
// how bright each of red, green and blue looks; light itself adds up
// differently, so anything that mixes colours or weighs them works in
// "linear" amounts and converts back.

export type Rgb = [red: number, green: number, blue: number];

const GAMMA = 2.2;

// A web colour's red, green and blue, each from 0 to 1, as written.
export function rgb(colour: string): Rgb {
  const hex = Number.parseInt(colour.slice(1), 16);
  return [(hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

// The same as amounts of light.
export function linear(colour: string): Rgb {
  return rgb(colour).map((channel) => channel ** GAMMA) as Rgb;
}

// Whether a colour is light enough that dark marks show up on it better
// than white ones.
export function isPale(colour: string): boolean {
  const [red, green, blue] = linear(colour);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.35;
}

// A colour some share of the way towards another, as light mixes, in the
// form 0xRRGGBB.
export function mixed(from: string, to: string, share: number): number {
  const a = linear(from);
  const b = linear(to);
  return a
    .map((channel, index) => channel + (b[index] - channel) * share)
    .map((channel) => Math.round(channel ** (1 / GAMMA) * 255))
    .reduce((hex, channel) => (hex << 8) | channel, 0);
}
