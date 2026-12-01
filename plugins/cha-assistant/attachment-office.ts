// Bundled with the plugin. This fixed standard-library reader runs in the same OS
// sandbox as the native codecs. ZIP entries are read into memory, never extracted.
import { runAttachmentTool } from "./attachment-sandbox";

const script = String.raw`
import io, json, re, sys, zipfile
import xml.etree.ElementTree as ET

mode = sys.argv[1]
options = json.loads(sys.stdin.buffer.readline(4096))
notes, sheet_names = [], []
z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
members = z.infolist()
if len(members) > 400 or sum(i.file_size for i in members) > (24 << 20):
    raise ValueError()
names = set()
for i in members:
    if (i.filename in names or i.flag_bits & 1 or i.compress_type not in (0, 8)
            or i.file_size > (8 << 20) or i.file_size > max(1024, i.compress_size * 300)
            or '\\' in i.filename or '..' in i.filename.split('/') or i.filename.startswith('/')):
        raise ValueError()
    names.add(i.filename)

def xml(path):
    if z.getinfo(path).file_size > (4 << 20):
        raise ValueError()
    with z.open(path) as fp:
        raw = fp.read((4 << 20) + 1)
    enc = 'utf-16' if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
    source = raw.decode(enc)
    if len(raw) > (4 << 20) or '<!DOCTYPE' in source or '<!ENTITY' in source or '\0' in source:
        raise ValueError()
    return ET.fromstring(source)

types = xml('[Content_Types].xml')
main = 'word/document.xml' if mode == 'document' else 'xl/workbook.xml'
sub = 'wordprocessingml.document' if mode == 'document' else 'spreadsheetml.sheet'
expected = 'application/vnd.openxmlformats-officedocument.' + sub + '.main+xml'
if not any(x.tag == '{http://schemas.openxmlformats.org/package/2006/content-types}Override'
           and x.get('PartName') == '/' + main and x.get('ContentType') == expected for x in types):
    raise ValueError()
parts = []
length = 0
cut = False

def put(value):
    global length, cut
    available = 24000 - length
    if len(value) > available:
        cut = True
    if available:
        part = value[:available]
        parts.append(part)
        length += len(part)
    return length < 24000

if mode == 'document':
    ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    root = xml(main)
    if root.tag != ns + 'document': raise ValueError()
    for e in root.iter():
        if e.tag == ns + 'p' and length: put('\n')
        if e.tag == ns + 't': put(e.text or '')
        if e.tag == ns + 'tab': put('\t')
        if e.tag == ns + 'br': put('\n')
        if length >= 24000:
            cut = True
            break
else:
    ns = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    rels = '{http://schemas.openxmlformats.org/package/2006/relationships}'
    rid = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
    root = xml(main)
    if root.tag != ns + 'workbook': raise ValueError()
    targets = {}
    for link in xml('xl/_rels/workbook.xml.rels').findall(rels + 'Relationship'):
        if link.get('TargetMode') == 'External' or link.get('Type') != rid[1:-1] + '/worksheet':
            continue
        target = link.get('Target', '')
        path = target[1:] if target.startswith('/') else 'xl/' + target
        if re.fullmatch(r'xl/worksheets/[A-Za-z0-9_.-]+\.xml', path):
            targets[link.get('Id')] = path
    shared = []
    if 'xl/sharedStrings.xml' in names:
        for item in xml('xl/sharedStrings.xml').findall(ns + 'si'):
            shared.append(''.join(t.text or '' for t in item.iter(ns + 't')))
    sheets = [(s.get('name', ''), targets[s.get(rid + 'id')])
              for s in root.findall(ns + 'sheets/' + ns + 'sheet') if s.get(rid + 'id') in targets]
    if any(not name or len(name) > 120 for name, _ in sheets): raise ValueError()
    sheet_names = [name for name, _ in sheets[:64]]
    if len(sheets) > 64: notes.append(f'Показаны имена первых 64 из {len(sheets)} листов.')
    selected = options.get('sheet')
    query = options.get('find', '').casefold()
    scope = [(name, path) for name, path in sheets if name.casefold() == selected.casefold()] if selected else sheets
    if selected and not scope:
        put('Лист с таким именем не найден.')
    if len(scope) > 12: notes.append(f'Область чтения ограничена первыми 12 из {len(scope)} листов.')
    row_count = cells_read = characters_read = matches = skipped = visited = 0
    stop = False
    for name, path in scope[:12]:
        if stop: break
        if z.getinfo(path).file_size > (4 << 20):
            skipped += 1
            continue
        ws = xml(path)
        if ws.tag != ns + 'worksheet': raise ValueError()
        visited += 1
        labeled = False
        if not query:
            put('[' + name + ']\n')
            labeled = True
        for row in ws.iter(ns + 'row'):
            values, fields = [], []
            if row_count >= 50000: stop = True
            for cell in row.findall(ns + 'c'):
                if stop: break
                value = cell.findtext(ns + 'v', default='')
                kind = cell.get('t')
                if kind == 's': value = shared[int(value)] if value.isdigit() else ''
                if kind == 'inlineStr':
                    value = ''.join(t.text or '' for t in cell.iter(ns + 't'))
                cells_read += 1
                characters_read += len(value)
                if cells_read > 200000 or characters_read > 4000000:
                    stop = True
                    break
                if value:
                    values.append(value)
                    fields.append(cell.get('r', '') + ' ' + value)
            if stop:
                notes.append('Проверена часть строк. Достигнут лимит чтения книги.')
                break
            row_count += 1
            if query and query not in ' '.join(values).casefold(): continue
            if query: matches += 1
            if not labeled:
                put('[' + name + ']\n')
                labeled = True
            if not put('\t'.join(fields) + '\n'):
                notes.append('Вывод ограничен 24 000 символов. Дальнейшие строки не проверялись.')
                stop = True
                break
    if skipped: notes.append(f'Пропущено листов с XML больше 4 МиБ — {skipped}.')
    if scope:
        notes.append(f'Обработано листов {visited} из {len(scope)}, проверено строк {row_count}.')
        if query and matches:
            notes.append(f'Найдено строк в проверенной области — {matches}.')
        elif query:
            put('В проверенной части книги совпадений нет.')
        elif not parts:
            put('В проверенной части книги нет доступных строк.')
    if not sheets: put('В книге нет доступных рабочих листов.')
if mode == 'document' and cut: notes.append('Показана часть документа.')
print(json.dumps({'text': ''.join(parts).strip(), 'note': ' '.join(notes), 'sheets': sheet_names}, ensure_ascii=False))
`;

export async function readOffice(
  data: Buffer,
  kind: "document" | "spreadsheet",
  options: { sheet?: string; find?: string },
) {
  const result = await runAttachmentTool(
    "python3",
    ["-I", "-B", "-S", "-X", "utf8", "-c", script, kind],
    Buffer.concat([Buffer.from(JSON.stringify(options) + "\n"), data]),
    { maxOutputBytes: 160000, timeoutMs: 7000 },
  );
  const parsed: unknown = JSON.parse(result.toString("utf8"));
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("text" in parsed) ||
    typeof parsed.text !== "string" ||
    !parsed.text.trim()
  )
    throw Error("В документе нет доступного текста.");
  return {
    kind,
    text: parsed.text.slice(0, 24000),
    ...("note" in parsed && typeof parsed.note === "string" && parsed.note
      ? { note: parsed.note.slice(0, 1000) }
      : {}),
    ...(kind === "spreadsheet" &&
    "sheets" in parsed &&
    Array.isArray(parsed.sheets)
      ? {
          sheets: parsed.sheets
            .slice(0, 64)
            .filter(
              (s): s is string => typeof s === "string" && s.length <= 120,
            ),
        }
      : {}),
  };
}
