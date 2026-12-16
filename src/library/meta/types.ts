import type { MusicalKey } from '../../core/types';

export interface ParsedPicture {
  mime: string;
  data: Uint8Array;
  /** ID3/FLAC picture type (3 = front cover). */
  type?: number;
}

/** Everything a parser could extract. All fields optional. */
export interface ParsedMetadata {
  format: string;
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
  year?: number | null;
  comment?: string;
  bpm?: number | null;
  key?: MusicalKey | null;
  /** Raw key text as found in the tag. */
  keyText?: string;
  /** 0..5 */
  rating?: number;
  duration?: number | null;
  sampleRate?: number;
  channels?: number;
  bitrate?: number; // kbps
  picture?: ParsedPicture;
  /** Non-fatal parser issues (truncated frames etc.). */
  warnings?: string[];
}

/** ID3v1 genre list incl. Winamp extensions (index = genre number). */
export const ID3_GENRES = [
  'Blues', 'Classic Rock', 'Country', 'Dance', 'Disco', 'Funk', 'Grunge', 'Hip-Hop', 'Jazz', 'Metal',
  'New Age', 'Oldies', 'Other', 'Pop', 'R&B', 'Rap', 'Reggae', 'Rock', 'Techno', 'Industrial',
  'Alternative', 'Ska', 'Death Metal', 'Pranks', 'Soundtrack', 'Euro-Techno', 'Ambient', 'Trip-Hop', 'Vocal', 'Jazz+Funk',
  'Fusion', 'Trance', 'Classical', 'Instrumental', 'Acid', 'House', 'Game', 'Sound Clip', 'Gospel', 'Noise',
  'AlternRock', 'Bass', 'Soul', 'Punk', 'Space', 'Meditative', 'Instrumental Pop', 'Instrumental Rock', 'Ethnic', 'Gothic',
  'Darkwave', 'Techno-Industrial', 'Electronic', 'Pop-Folk', 'Eurodance', 'Dream', 'Southern Rock', 'Comedy', 'Cult', 'Gangsta',
  'Top 40', 'Christian Rap', 'Pop/Funk', 'Jungle', 'Native American', 'Cabaret', 'New Wave', 'Psychadelic', 'Rave', 'Showtunes',
  'Trailer', 'Lo-Fi', 'Tribal', 'Acid Punk', 'Acid Jazz', 'Polka', 'Retro', 'Musical', 'Rock & Roll', 'Hard Rock',
  'Folk', 'Folk-Rock', 'National Folk', 'Swing', 'Fast Fusion', 'Bebob', 'Latin', 'Revival', 'Celtic', 'Bluegrass',
  'Avantgarde', 'Gothic Rock', 'Progressive Rock', 'Psychedelic Rock', 'Symphonic Rock', 'Slow Rock', 'Big Band', 'Chorus', 'Easy Listening', 'Acoustic',
  'Humour', 'Speech', 'Chanson', 'Opera', 'Chamber Music', 'Sonata', 'Symphony', 'Booty Bass', 'Primus', 'Porn Groove',
  'Satire', 'Slow Jam', 'Club', 'Tango', 'Samba', 'Folklore', 'Ballad', 'Power Ballad', 'Rhythmic Soul', 'Freestyle',
  'Duet', 'Punk Rock', 'Drum Solo', 'A capella', 'Euro-House', 'Dance Hall', 'Goa', 'Drum & Bass', 'Club-House', 'Hardcore',
  'Terror', 'Indie', 'BritPop', 'Negerpunk', 'Polsk Punk', 'Beat', 'Christian Gangsta Rap', 'Heavy Metal', 'Black Metal', 'Crossover',
  'Contemporary Christian', 'Christian Rock', 'Merengue', 'Salsa', 'Thrash Metal', 'Anime', 'JPop', 'Synthpop', 'Abstract', 'Art Rock',
  'Baroque', 'Bhangra', 'Big Beat', 'Breakbeat', 'Chillout', 'Downtempo', 'Dub', 'EBM', 'Eclectic', 'Electro',
  'Electroclash', 'Emo', 'Experimental', 'Garage', 'Global', 'IDM', 'Illbient', 'Industro-Goth', 'Jam Band', 'Krautrock',
  'Leftfield', 'Lounge', 'Math Rock', 'New Romantic', 'Nu-Breakz', 'Post-Punk', 'Post-Rock', 'Psytrance', 'Shoegaze', 'Space Rock',
  'Trop Rock', 'World Music', 'Neoclassical', 'Audiobook', 'Audio Theatre', 'Neue Deutsche Welle', 'Podcast', 'Indie Rock', 'G-Funk', 'Dubstep',
  'Garage Rock', 'Psybient',
];

export function genreName(n: number): string | undefined {
  return Number.isInteger(n) && n >= 0 && n < ID3_GENRES.length ? ID3_GENRES[n] : undefined;
}

/** Turn a POPM byte (0..255) into 0..5 stars (WMP convention 1/64/128/196/255). */
export function popmToStars(v: number): number {
  if (v <= 0) return 0;
  if (v < 32) return 1;
  if (v < 96) return 2;
  if (v < 160) return 3;
  if (v < 224) return 4;
  return 5;
}

/** Parse year out of "2004", "2004-05-01", "2004-05-01T10:00" etc. */
export function parseYear(s: string | undefined): number | null {
  if (!s) return null;
  const m = /(\d{4})/.exec(s);
  if (!m) return null;
  const y = +m[1];
  return y > 0 ? y : null;
}

export function parseBpm(s: string | number | undefined): number | null {
  if (s === undefined || s === null || s === '') return null;
  const n = typeof s === 'number' ? s : parseFloat(String(s).replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n < 1000 ? Math.round(n * 100) / 100 : null;
}
