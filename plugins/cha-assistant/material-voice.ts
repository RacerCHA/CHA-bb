import { runAttachmentTool } from "./attachment-sandbox";

export const maxVoiceBytes = 6 * 1024 * 1024;
const secondsLimit = 600;
const sampleRate = 16000;
const maxPcmBytes = secondsLimit * sampleRate * 2;

export async function voiceWave(input: Buffer, duration?: number | null) {
  // The first Ogg page of an Opus stream contains its identification packet.
  const segments = input[26] || 0;
  if (
    !input.length ||
    input.length > maxVoiceBytes ||
    (duration ?? 0) > secondsLimit
  )
    throw Error("Голосовое превышает 10 минут или 6 МиБ");
  if (
    input.toString("ascii", 0, 4) !== "OggS" ||
    input[4] !== 0 ||
    input[5] !== 2 ||
    !segments ||
    input.toString("ascii", 27 + segments, 35 + segments) !== "OpusHead"
  )
    throw Error(
      "Формат голосового не подтверждён. Поддерживается Telegram Ogg/Opus",
    );
  const pcm = await runAttachmentTool(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "error",
      "-xerror",
      "-max_alloc",
      "67108864",
      "-threads",
      "1",
      "-protocol_whitelist",
      "pipe",
      "-f",
      "ogg",
      "-c:a",
      "opus",
      "-i",
      "pipe:0",
      "-map",
      "0:a:0",
      "-vn",
      "-sn",
      "-dn",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      "-t",
      String(secondsLimit + 1),
      "-c:a",
      "pcm_s16le",
      "-f",
      "s16le",
      "pipe:1",
    ],
    input,
    { maxOutputBytes: maxPcmBytes + 32000, timeoutMs: 30000 },
  );
  if (!pcm.length || pcm.length % 2 || pcm.length > maxPcmBytes)
    throw Error("Голосовое пустое или длиннее 10 минут");
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return new Blob([header, new Uint8Array(pcm)], { type: "audio/wav" });
}
