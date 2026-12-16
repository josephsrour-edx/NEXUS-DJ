import { describe, expect, it } from 'vitest';
import { bufferReader } from '../../../src/library/meta/bytes';
import { parseId3v1, parseId3v2, deunsync, parseGenreText } from '../../../src/library/meta/id3';
import { parseBufferMetadata } from '../../../src/library/meta/index';
import { parseMp3 } from '../../../src/library/meta/mp3';
import { parseFlac } from '../../../src/library/meta/flac';
import { parseMp4 } from '../../../src/library/meta/mp4';
import { parseWav, parseAiff } from '../../../src/library/meta/riff';
import { parseOgg } from '../../../src/library/meta/ogg';
import { camelotToKey, formatKey, keysCompatible, parseKey } from '../../../src/library/keys';
import {
  PNG, aiffFile, apic, be32, box, cat, comm, dataBox, enc, flacFile, flacPicture, frame22, frame23, frame24, id3Tag, id3v1,
  latin, m4aFile, mp3Frames, oggOpusFile, oggVorbisFile, popm, txt, wavFile,
} from './fixtures';

describe('ID3v2', () => {
  it('parses v2.3 text, numeric genre, COMM, POPM, APIC (latin1 + UTF-16)', async () => {
    const tag = id3Tag(3, [
      frame23('TIT2', txt('Señorita', 1)),
      frame23('TPE1', txt('DJ Ünïcode', 0)),
      frame23('TALB', txt('Album', 0)),
      frame23('TCON', txt('(31)', 0)),
      frame23('TYER', txt('1999', 0)),
      frame23('TBPM', txt('128', 0)),
      frame23('TKEY', txt('Am', 0)),
      frame23('COMM', comm('iTunNORM', ' 0000')),
      frame23('COMM', comm('', 'great track')),
      frame23('POPM', popm(196)),
      frame23('APIC', apic('image/png', 3, PNG)),
    ]);
    const m = (await parseId3v2(tag))!;
    expect(m.title).toBe('Señorita');
    expect(m.artist).toBe('DJ Ünïcode');
    expect(m.album).toBe('Album');
    expect(m.genre).toBe('Trance');
    expect(m.year).toBe(1999);
    expect(m.bpm).toBe(128);
    expect(m.key).toEqual({ tonic: 9, mode: 'minor' });
    expect(m.comment).toBe('great track');
    expect(m.rating).toBe(4);
    expect(m.picture?.mime).toBe('image/png');
    expect(Array.from(m.picture!.data)).toEqual(Array.from(PNG));
  });

  it('parses v2.4 syncsafe sizes, UTF-8, TDRC, multiple genres, extended header, frame unsync + data length', async () => {
    const titleData = txt('Ÿ€s', 3);
    // per-frame unsynchronisation: insert 0x00 after each 0xFF
    const picRaw = cat(PNG, [0xff, 0xe0, 0xff]);
    const pic = apic('image/png', 3, picRaw);
    const unsynced: number[] = [];
    for (const b of pic) { unsynced.push(b); if (b === 0xff) unsynced.push(0); }
    const withDli = cat([0, 0, 0, pic.length & 127], Uint8Array.from(unsynced)); // small, so syncsafe = plain
    const ext = cat([0, 0, 0, 6], [1, 0]); // v2.4 ext header: size 6 incl. itself
    const tag = id3Tag(4, [
      frame24('TIT2', titleData),
      frame24('TPE1', txt('A\0B', 3)),
      frame24('TCON', txt('Techno\x0035', 3)),
      frame24('TDRC', txt('2021-03-04', 3)),
      frame24('TKEY', txt('8A', 3)),
      frame24('APIC', withDli, 0x0003),
    ], { flags: 0x40, ext });
    const m = (await parseId3v2(tag))!;
    expect(m.title).toBe('Ÿ€s');
    expect(m.artist).toBe('A, B');
    expect(m.genre).toBe('Techno, House');
    expect(m.year).toBe(2021);
    expect(m.key).toEqual({ tonic: 9, mode: 'minor' });
    expect(Array.from(m.picture!.data)).toEqual(Array.from(picRaw));
  });

  it('handles tag-level unsynchronisation in v2.3', async () => {
    const frames = frame23('TIT2', cat([0], latin('A\xffB')));
    const out: number[] = [];
    for (const b of frames) { out.push(b); if (b === 0xff) out.push(0); }
    const body = cat(Uint8Array.from(out), new Uint8Array(8));
    const tag = cat(latin('ID3'), [3, 0, 0x80], [0, 0, 0, body.length], body);
    expect(deunsync(Uint8Array.from([0xff, 0, 1]))).toEqual(Uint8Array.from([0xff, 1]));
    const m = (await parseId3v2(tag))!;
    expect(m.title).toBe('AÿB');
  });

  it('parses v2.2 frames incl. PIC', async () => {
    const pic = cat([0], latin('PNG'), [3], latin('d'), [0], PNG);
    const tag = id3Tag(2, [frame22('TT2', txt('Old', 0)), frame22('TP1', txt('Timer', 0)), frame22('TCO', txt('(17)Rock', 0)), frame22('PIC', pic)]);
    const m = (await parseId3v2(tag))!;
    expect(m).toMatchObject({ title: 'Old', artist: 'Timer', genre: 'Rock' });
    expect(m.picture?.mime).toBe('image/png');
  });

  it('genre text variants', () => {
    expect(parseGenreText(['(4)(9)Eurodance'])).toBe('Eurodance');
    expect(parseGenreText(['(4)'])).toBe('Disco');
    expect(parseGenreText(['17'])).toBe('Rock');
    expect(parseGenreText(['(RX)'])).toBe('Remix');
  });

  it('ID3v1 fallback', () => {
    const m = parseId3v1(id3v1('T1', 'A1', 'Al1', '1987', 'c', 35))!;
    expect(m).toMatchObject({ title: 'T1', artist: 'A1', album: 'Al1', year: 1987, comment: 'c', genre: 'House' });
  });
});

describe('MP3 container', () => {
  it('CBR duration estimate + ID3v1 fill-in', async () => {
    const tag = id3Tag(3, [frame23('TIT2', txt('CBR', 0))]);
    const file = cat(tag, mp3Frames(100), id3v1('', 'Fallback Artist', '', '2001', '', 0));
    const m = await parseMp3(bufferReader(file));
    expect(m.title).toBe('CBR');
    expect(m.artist).toBe('Fallback Artist');
    expect(m.sampleRate).toBe(44100);
    expect(m.duration).toBeCloseTo((100 * 417 * 8) / 128000, 3);
  });

  it('Xing header frame count -> exact duration', async () => {
    const file = cat(mp3Frames(20, 1000));
    const m = await parseMp3(bufferReader(file));
    expect(m.duration).toBeCloseTo((1000 * 1152) / 44100, 6);
  });

  it('VBRI header', async () => {
    const frames = mp3Frames(10);
    frames.set(cat(latin('VBRI'), [0, 1, 0, 0, 0, 0], be32(0), be32(500)), 36);
    const m = await parseMp3(bufferReader(frames));
    expect(m.duration).toBeCloseTo((500 * 1152) / 44100, 6);
  });
});

describe('FLAC', () => {
  it('STREAMINFO duration, Vorbis comments, PICTURE', async () => {
    const file = flacFile(44100, 2, 44100 * 200, ['TITLE=Flac Song', 'ARTIST=X', 'ARTIST=Y', 'ALBUM=LP', 'GENRE=Deep House', 'DATE=2018-01-01', 'BPM=122.5', 'INITIALKEY=11B', 'COMMENT=hi'], flacPicture(3, 'image/png', PNG));
    const m = await parseFlac(bufferReader(file));
    expect(m).toMatchObject({ title: 'Flac Song', artist: 'X, Y', album: 'LP', genre: 'Deep House', year: 2018, bpm: 122.5, comment: 'hi', sampleRate: 44100, channels: 2 });
    expect(m.duration).toBeCloseTo(200, 6);
    expect(m.key).toEqual({ tonic: 9, mode: 'major' });
    expect(m.picture?.data.length).toBe(PNG.length);
  });
});

describe('MP4/M4A', () => {
  it('ilst atoms + mvhd duration', async () => {
    const items = [
      box('©nam', dataBox(1, enc.encode('M4A Title'))),
      box('©ART', dataBox(1, enc.encode('M4A Artist'))),
      box('©alb', dataBox(1, enc.encode('M4A Album'))),
      box('©gen', dataBox(1, enc.encode('Disco'))),
      box('©day', dataBox(1, enc.encode('2012-05-05T00:00:00Z'))),
      box('tmpo', dataBox(21, Uint8Array.from([0, 124]))),
      box('covr', dataBox(14, PNG)),
      box('----', box('mean', new Uint8Array(4), latin('com.apple.iTunes')), box('name', new Uint8Array(4), latin('initialkey')), dataBox(1, enc.encode('F#m'))),
    ];
    const m = await parseMp4(bufferReader(m4aFile(items, 1000, 215_500)));
    expect(m).toMatchObject({ title: 'M4A Title', artist: 'M4A Artist', album: 'M4A Album', genre: 'Disco', year: 2012, bpm: 124 });
    expect(m.duration).toBeCloseTo(215.5, 6);
    expect(m.picture?.mime).toBe('image/png');
    expect(m.key).toEqual({ tonic: 6, mode: 'minor' });
  });
});

describe('WAV / AIFF', () => {
  it('WAV fmt duration + LIST INFO', async () => {
    const file = wavFile(44100, 2, 44100 * 3, [['INAM', 'Wav Title'], ['IART', 'Wav Artist'], ['IPRD', 'Wav Album'], ['IGNR', 'Techno'], ['ICRD', '2003'], ['ICMT', 'note']]);
    const m = await parseWav(bufferReader(file));
    expect(m).toMatchObject({ title: 'Wav Title', artist: 'Wav Artist', album: 'Wav Album', genre: 'Techno', year: 2003, comment: 'note', sampleRate: 44100, channels: 2 });
    expect(m.duration).toBeCloseTo(3, 6);
  });

  it('WAV embedded id3 chunk wins over INFO', async () => {
    const id3 = id3Tag(3, [frame23('TIT2', txt('From ID3', 0)), frame23('TBPM', txt('90', 0))]);
    const m = await parseWav(bufferReader(wavFile(48000, 1, 4800, [['INAM', 'From INFO'], ['IART', 'Info Artist']], id3)));
    expect(m.title).toBe('From ID3');
    expect(m.artist).toBe('Info Artist');
    expect(m.bpm).toBe(90);
    expect(m.duration).toBeCloseTo(0.1, 6);
  });

  it('AIFF COMM duration (80-bit float) + ID3 chunk', async () => {
    const id3 = id3Tag(4, [frame24('TIT2', txt('Aiff Title')), frame24('TKEY', txt('Ebm'))]);
    const m = await parseAiff(bufferReader(aiffFile(44100, 2, 44100 * 5, id3, 'Name Chunk')));
    expect(m.title).toBe('Aiff Title');
    expect(m.sampleRate).toBe(44100);
    expect(m.duration).toBeCloseTo(5, 6);
    expect(m.key).toEqual({ tonic: 3, mode: 'minor' });
  });
});

describe('Ogg', () => {
  it('Vorbis comment + granule duration', async () => {
    const m = await parseOgg(bufferReader(oggVorbisFile(44100, 44100 * 10, ['TITLE=Ogg', 'ARTIST=Vorb', 'BPM=100'])));
    expect(m).toMatchObject({ format: 'ogg', title: 'Ogg', artist: 'Vorb', bpm: 100, sampleRate: 44100 });
    expect(m.duration).toBeCloseTo(10, 6);
  });
  it('Opus tags + preskip-corrected duration', async () => {
    const m = await parseOgg(bufferReader(oggOpusFile(48000 * 4 + 312, 312, ['TITLE=Opus'])));
    expect(m.format).toBe('opus');
    expect(m.title).toBe('Opus');
    expect(m.duration).toBeCloseTo(4, 6);
  });
});

describe('container detection', () => {
  it('dispatches by magic bytes and never throws', async () => {
    expect((await parseBufferMetadata(flacFile(44100, 2, 44100, ['TITLE=a']), 'x.flac')).format).toBe('flac');
    expect((await parseBufferMetadata(wavFile(8000, 1, 8000, []), 'x.wav')).format).toBe('wav');
    expect((await parseBufferMetadata(cat(id3Tag(3, []), mp3Frames(5)), 'x.mp3')).format).toBe('mp3');
    const junk = await parseBufferMetadata(Uint8Array.from([1, 2, 3]), 'broken.flac');
    expect(junk.warnings?.length).toBeGreaterThan(0);
  });
});

describe('key parsing', () => {
  it.each([
    ['Am', 9, 'minor'], ['A minor', 9, 'minor'], ['A min', 9, 'minor'], ['8A', 9, 'minor'], ['08a', 9, 'minor'],
    ['1m', 9, 'minor'], ['C', 0, 'major'], ['8B', 0, 'major'], ['1d', 0, 'major'], ['C#m', 1, 'minor'],
    ['Dbm', 1, 'minor'], ['Bb', 10, 'major'], ['F♯ min', 6, 'minor'], ['Ebmaj', 3, 'major'], ['1A', 8, 'minor'],
    ['12B', 4, 'major'], ['6d', 11, 'major'], ['Gb major', 6, 'major'], ['bm', 11, 'minor'],
  ])('%s', (s, tonic, mode) => {
    expect(parseKey(s)).toEqual({ tonic, mode });
  });
  it('rejects junk', () => {
    for (const s of ['', 'o', '-', 'H', '13A', 'Xm', 'A foo']) expect(parseKey(s)).toBeNull();
  });
  it('formats + Camelot compatibility', () => {
    expect(formatKey(camelotToKey(8, 'A'), 'camelot')).toBe('8A');
    expect(formatKey({ tonic: 9, mode: 'minor' }, 'openkey')).toBe('1m');
    const am = parseKey('8A');
    expect(keysCompatible(am, parseKey('9A'))).toBe(true);
    expect(keysCompatible(am, parseKey('7A'))).toBe(true);
    expect(keysCompatible(am, parseKey('8B'))).toBe(true);
    expect(keysCompatible(parseKey('12A'), parseKey('1A'))).toBe(true);
    expect(keysCompatible(am, parseKey('10A'))).toBe(false);
    expect(keysCompatible(am, parseKey('9B'))).toBe(false);
  });
});
