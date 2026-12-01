import { open } from "node:fs/promises";
import type { HdrMetadata } from "./managed-color.ts";
function box(type: string, bytes: Buffer) {
  const b = Buffer.alloc(8 + bytes.length);
  b.writeUInt32BE(b.length);
  b.write(type, 4, 4, "ascii");
  bytes.copy(b, 8);
  return b;
}
function payload(h: HdrMetadata) {
  // ISO/IEC 23008-2 mastering display colour volume, primaries in G,B,R order.
  const md = Buffer.alloc(24);
  [8500, 39850, 6550, 2300, 35400, 14600, 15635, 16450].forEach((v, i) =>
    md.writeUInt16BE(v, i * 2),
  );
  md.writeUInt32BE(Math.round(h.maxNits * 10000), 16);
  md.writeUInt32BE(Math.round(h.minNits * 10000), 20);
  const atoms = [box("mdcv", md)];
  if (h.maxCLL && h.maxFALL) {
    const cl = Buffer.alloc(4);
    cl.writeUInt16BE(h.maxCLL);
    cl.writeUInt16BE(h.maxFALL, 2);
    atoms.push(box("clli", cl));
  }
  return Buffer.concat(atoms);
}
/** The private staging muxer writes moov last. Growing it leaves every original media offset intact. */
export async function proresMetadata(file: string, h?: HdrMetadata) {
  const fd = await open(file, "r+");
  try {
    const size = (await fd.stat()).size;
    let at = 0;
    while (at < size) {
      const hdr = Buffer.alloc(16);
      await fd.read(hdr, 0, 16, at);
      const type = hdr.toString("ascii", 4, 8),
        short = hdr.readUInt32BE(0),
        n = short === 1 ? Number(hdr.readBigUInt64BE(8)) : short || size - at;
      if (n < 8 || at + n > size) throw Error("Повреждён атом MOV");
      if (type !== "moov") {
        at += n;
        continue;
      }
      if (at + n !== size || n > 256e6)
        throw Error("Нужен завершающий moov для HDR-метаданных");
      const original = Buffer.alloc(n);
      await fd.read(original, 0, n, at);
      const fields = h ? payload(h) : Buffer.alloc(0);
      let touched = false;
      function rewrite(bytes: Buffer): Buffer {
        const output: Buffer[] = [];
        for (let pos = 0; pos < bytes.length; ) {
          const length = bytes.readUInt32BE(pos),
            type = bytes.toString("ascii", pos + 4, pos + 8);
          if (length < 8 || pos + length > bytes.length)
            throw Error("Повреждена таблица MOV");
          const data = bytes.subarray(pos + 8, pos + length);
          if (["moov", "trak", "mdia", "minf", "stbl"].includes(type))
            output.push(box(type, rewrite(data)));
          else if (type === "stsd")
            output.push(
              box(
                type,
                Buffer.concat([data.subarray(0, 8), rewrite(data.subarray(8))]),
              ),
            );
          else if (
            ["apch", "apcn", "ap4h", "ap4x", "apcs", "apco"].includes(type)
          ) {
            const children = data.subarray(78),
              keep: Buffer[] = [];
            for (let i = 0; i < children.length; ) {
              const len = children.readUInt32BE(i);
              if (len < 8 || i + len > children.length)
                throw Error("Повреждено описание ProRes");
              const child = children.toString("ascii", i + 4, i + 8);
              if (
                child === "colr" &&
                children.toString("ascii", i + 8, i + 12) === "nclc"
              ) {
                // QuickTime nclc has no range flag. ISO nclx signals the same CICP triple and limited range.
                keep.push(
                  box(
                    "colr",
                    Buffer.concat([
                      Buffer.from("nclx"),
                      children.subarray(i + 12, i + 18),
                      Buffer.from([0]),
                    ]),
                  ),
                );
              } else if (child !== "mdcv" && child !== "clli")
                keep.push(children.subarray(i, i + len));
              i += len;
            }
            output.push(
              box(type, Buffer.concat([data.subarray(0, 78), ...keep, fields])),
            );
            touched = true;
          } else output.push(bytes.subarray(pos, pos + length));
          pos += length;
        }
        return Buffer.concat(output);
      }
      const updated = rewrite(original);
      if (!touched) throw Error("Отсутствует описание ProRes");
      let done = 0;
      while (done < updated.length) {
        const w = await fd.write(
          updated,
          done,
          updated.length - done,
          at + done,
        );
        if (!w.bytesWritten) throw Error("Ошибка записи HDR-метаданных");
        done += w.bytesWritten;
      }
      await fd.truncate(at + updated.length);
      return;
    }
    throw Error("Отсутствует таблица MOV");
  } finally {
    await fd.close();
  }
}
