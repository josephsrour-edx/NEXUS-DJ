/** Library dialogs: metadata editor (incl. BPM/key override) and smart-playlist rule editor. */
import type { PlaylistNode, SmartField, SmartOp, SmartRule, SmartRules, TrackRecord } from '../../core/types';
import { h } from '../core/dom';
import type { Ui } from '../core/ui';
import { formatKey, parseKey } from '../util/format';
import { COLOR_TAGS } from './table';

function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  return h('label', { class: 'nx-field' }, h('span', { text: label }), input, hint ? h('small', { text: hint }) : null);
}
function textInput(v: string | number | null | undefined, type = 'text'): HTMLInputElement {
  return h('input', { class: 'nx-input', attrs: { type, value: v == null ? '' : String(v) } });
}

export function editMetadata(u: Ui, tracks: TrackRecord[]): void {
  if (!tracks.length) return;
  const one = tracks.length === 1 ? tracks[0] : null;
  const multi = !one;
  const v = (k: keyof TrackRecord) => (one ? (one[k] as string | number | null) : '');
  const title = textInput(v('title'));
  const artist = textInput(v('artist'));
  const album = textInput(v('album'));
  const genre = textInput(v('genre'));
  const year = textInput(v('year'), 'number');
  const comment = textInput(v('comment'));
  const rating = h('select', { class: 'nx-select' }, ...(multi ? [h('option', { attrs: { value: '' }, text: '(unchanged)' })] : []),
    ...[0, 1, 2, 3, 4, 5].map((r) => h('option', { attrs: { value: r }, text: r ? '★'.repeat(r) : 'none' })));
  if (one) rating.value = String(one.rating);
  const colour = h('select', { class: 'nx-select' }, ...(multi ? [h('option', { attrs: { value: '' }, text: '(unchanged)' })] : []),
    h('option', { attrs: { value: 'none' }, text: 'none' }), ...COLOR_TAGS.map((c) => h('option', { attrs: { value: c }, text: c, style: { color: c } })));
  if (one) colour.value = one.colorTag ?? 'none';
  const bpm = textInput(one?.userBpm ?? '', 'number');
  bpm.step = '0.01';
  bpm.placeholder = one?.bpm ? `${one.bpm.toFixed(2)} (detected)` : 'auto';
  const key = textInput(one?.userKey ? formatKey(one.userKey, u.settings.keyNotation) : '');
  key.placeholder = one?.key ? `${formatKey(one.key, u.settings.keyNotation)} (detected)` : 'e.g. 8A, 1m, F#m';
  const body = h('div', { class: 'form-grid' },
    multi ? h('p', { class: 'form-note', text: `Editing ${tracks.length} tracks — empty fields are left unchanged.` }) : null,
    field('Title', title), field('Artist', artist), field('Album', album), field('Genre', genre),
    field('Year', year), field('Comment', comment), field('Rating', rating), field('Colour tag', colour),
    field('BPM override', bpm, 'Leave empty to use the analysed / tagged BPM'),
    field('Key override', key, 'Any notation: 8A · 1m · F#m. Leave empty for auto'));
  u.overlays.modal(multi ? `Edit ${tracks.length} tracks` : `Edit — ${one!.title || one!.fileName}`, body, {
    wide: true,
    buttons: [
      { label: 'Cancel', action: () => {} },
      {
        label: 'Save', primary: true, action: async () => {
          const patch: Partial<TrackRecord> = {};
          const str = (inp: HTMLInputElement, k: 'title' | 'artist' | 'album' | 'genre' | 'comment') => {
            if (multi && inp.value === '') return;
            patch[k] = inp.value;
          };
          str(title, 'title'); str(artist, 'artist'); str(album, 'album'); str(genre, 'genre'); str(comment, 'comment');
          if (!(multi && year.value === '')) patch.year = year.value ? Number(year.value) : null;
          if (rating.value !== '') patch.rating = Number(rating.value);
          if (colour.value !== '') patch.colorTag = colour.value === 'none' ? null : colour.value;
          if (bpm.value.trim()) {
            const b = Number(bpm.value);
            if (!(b >= 20 && b <= 400)) { u.toast('BPM must be between 20 and 400', 'warn'); return false; }
            patch.userBpm = b;
          } else if (!multi) patch.userBpm = null;
          if (key.value.trim()) {
            const k = parseKey(key.value);
            if (!k) { u.toast(`Unrecognised key "${key.value}"`, 'warn'); return false; }
            patch.userKey = k;
          } else if (!multi) patch.userKey = null;
          for (const t of tracks) {
            const r = await u.guard('Save metadata', () => u.app.library.updateTrack(t.id, patch));
            if (r) u.tracks.put(r);
          }
          return true;
        },
      },
    ],
  });
}

const FIELDS: { f: SmartField; label: string; type: 'text' | 'number' | 'date' | 'key' }[] = [
  { f: 'title', label: 'Title', type: 'text' }, { f: 'artist', label: 'Artist', type: 'text' }, { f: 'album', label: 'Album', type: 'text' },
  { f: 'genre', label: 'Genre', type: 'text' }, { f: 'comment', label: 'Comment', type: 'text' }, { f: 'format', label: 'Format', type: 'text' },
  { f: 'bpm', label: 'BPM', type: 'number' }, { f: 'key', label: 'Key', type: 'key' }, { f: 'rating', label: 'Rating', type: 'number' },
  { f: 'year', label: 'Year', type: 'number' }, { f: 'duration', label: 'Duration (s)', type: 'number' }, { f: 'playCount', label: 'Play count', type: 'number' },
  { f: 'colorTag', label: 'Colour tag', type: 'text' }, { f: 'addedAt', label: 'Date added', type: 'date' }, { f: 'lastPlayedAt', label: 'Last played', type: 'date' },
];
const OPS: Record<string, { op: SmartOp; label: string }[]> = {
  text: [{ op: 'contains', label: 'contains' }, { op: 'notContains', label: 'does not contain' }, { op: 'is', label: 'is' }, { op: 'isNot', label: 'is not' }],
  number: [{ op: 'is', label: '=' }, { op: 'gt', label: '>' }, { op: 'lt', label: '<' }, { op: 'between', label: 'between' }],
  date: [{ op: 'inLastDays', label: 'in the last (days)' }, { op: 'gt', label: 'after' }, { op: 'lt', label: 'before' }],
  key: [{ op: 'is', label: 'is' }, { op: 'keyCompatible', label: 'is compatible with' }],
};

/** Create (node = null) or edit a smart playlist. */
export function editSmartPlaylist(u: Ui, node: PlaylistNode | null, parentId: string | null): void {
  const rules: SmartRules = node?.rules ? JSON.parse(JSON.stringify(node.rules)) : { match: 'all', rules: [{ field: 'genre', op: 'contains', value: '' }] };
  const name = textInput(node?.name ?? 'New smart playlist');
  const match = h('select', { class: 'nx-select' }, h('option', { attrs: { value: 'all' }, text: 'all rules' }), h('option', { attrs: { value: 'any' }, text: 'any rule' }));
  match.value = rules.match;
  const limit = textInput(rules.limit ?? '', 'number');
  limit.placeholder = 'no limit';
  const sortField = h('select', { class: 'nx-select' }, h('option', { attrs: { value: '' }, text: '(default)' }), ...FIELDS.map((f) => h('option', { attrs: { value: f.f }, text: f.label })));
  sortField.value = rules.sort?.field ?? '';
  const sortDir = h('select', { class: 'nx-select' }, h('option', { attrs: { value: 'asc' }, text: 'ascending' }), h('option', { attrs: { value: 'desc' }, text: 'descending' }));
  sortDir.value = rules.sort?.dir ?? 'asc';
  const list = h('div', { class: 'rule-list' });

  const renderRules = () => {
    list.replaceChildren();
    rules.rules.forEach((r, i) => {
      const fd = FIELDS.find((f) => f.f === r.field) ?? FIELDS[0];
      const fSel = h('select', { class: 'nx-select' }, ...FIELDS.map((f) => h('option', { attrs: { value: f.f }, text: f.label })));
      fSel.value = r.field;
      const ops = OPS[fd.type];
      const oSel = h('select', { class: 'nx-select' }, ...ops.map((o) => h('option', { attrs: { value: o.op }, text: o.label })));
      if (!ops.some((o) => o.op === r.op)) r.op = ops[0].op;
      oSel.value = r.op;
      const valStr = (x: unknown) => {
        if (fd.type === 'key' && x && typeof x === 'object') return formatKey(x as { tonic: number; mode: 'major' | 'minor' }, u.settings.keyNotation);
        if (fd.type === 'date' && r.op !== 'inLastDays' && typeof x === 'number') return new Date(x).toISOString().slice(0, 10);
        return x == null ? '' : String(x);
      };
      const inType = fd.type === 'number' || (fd.type === 'date' && r.op === 'inLastDays') ? 'number' : fd.type === 'date' ? 'date' : 'text';
      const v1 = textInput(valStr(r.value), inType);
      const v2 = textInput(valStr(r.value2), inType);
      const parse = (s: string): unknown => {
        if (fd.type === 'number' || (fd.type === 'date' && r.op === 'inLastDays')) return s === '' ? null : Number(s);
        if (fd.type === 'date') return s ? new Date(s).getTime() : null;
        if (fd.type === 'key') return parseKey(s);
        return s;
      };
      fSel.addEventListener('change', () => { r.field = fSel.value as SmartField; r.value = ''; r.value2 = undefined; renderRules(); });
      oSel.addEventListener('change', () => { r.op = oSel.value as SmartOp; renderRules(); });
      v1.addEventListener('input', () => { r.value = parse(v1.value); });
      v2.addEventListener('input', () => { r.value2 = parse(v2.value); });
      list.append(h('div', { class: 'rule-row' }, fSel, oSel, v1, r.op === 'between' ? v2 : null,
        h('button', { class: 'nx-icon-btn', text: '✕', title: 'Remove rule', on: { click: () => { rules.rules.splice(i, 1); renderRules(); } } })));
    });
    list.append(h('button', { class: 'nx-btn', text: '+ Add rule', on: { click: () => { rules.rules.push({ field: 'artist', op: 'contains', value: '' } as SmartRule); renderRules(); } } }));
  };
  renderRules();
  const body = h('div', { class: 'smart-editor' },
    field('Name', name),
    h('div', { class: 'rule-match' }, h('span', { text: 'Match' }), match),
    list,
    h('div', { class: 'rule-match' }, h('span', { text: 'Limit' }), limit, h('span', { text: 'Sort' }), sortField, sortDir));
  u.overlays.modal(node ? `Smart playlist — ${node.name}` : 'New smart playlist', body, {
    wide: true,
    buttons: [
      { label: 'Cancel', action: () => {} },
      {
        label: 'Save', primary: true, action: async () => {
          rules.match = match.value as 'all' | 'any';
          rules.limit = limit.value ? Number(limit.value) : undefined;
          rules.sort = sortField.value ? { field: sortField.value as SmartField, dir: sortDir.value as 'asc' | 'desc' } : undefined;
          const bad = rules.rules.find((r) => r.field === 'key' && !r.value);
          if (bad) { u.toast('Key rules need a valid key (e.g. 8A)', 'warn'); return false; }
          if (node) await u.guard('Save smart playlist', () => u.app.library.updatePlaylist(node.id, { name: name.value.trim() || node.name, rules }));
          else await u.guard('Create smart playlist', () => u.app.library.createPlaylist({ parentId, kind: 'smart', name: name.value.trim() || 'Smart playlist', rules }));
          return true;
        },
      },
    ],
  });
}
