import { createHash } from "node:crypto";
import { z } from "zod";
import type { Draft } from "./contract";
import { draftDigest, type DB } from "./db";

export type GoogleCall = (
  tool: string,
  args: Record<string, unknown>,
  write?: boolean,
) => Promise<any>;
export type GoogleAPI = { google: { call: GoogleCall } };

export function sharedGoogle(db: DB, call: GoogleCall) {
  async function email() {
    return z.email().parse((await call("gmail.get_profile", {})).email);
  }
  async function send(d: Draft) {
    const row = db
      .prepare("SELECT status,digest FROM drafts WHERE id=?")
      .get(d.id) as { status: string; digest: string } | undefined;
    if (
      row?.status !== "sending" ||
      row.digest !== d.digest ||
      draftDigest(d) !== d.digest ||
      d.channel !== "gmail"
    )
      throw Error("Состав или согласование письма изменились");
    if (!z.email().safeParse(d.recipient).success || /[\r\n]/.test(d.subject))
      throw Error("Проверь адрес и тему согласованного письма");
    if ((await email()).toLowerCase() !== d.account.toLowerCase())
      throw Error("Изменился аккаунт Gmail");
    const plain = {
      mime_type: "text/plain",
      charset: "utf-8",
      body: { content: d.body },
    };
    const parts = d.files.map((f) => {
      const local = db
        .prepare("SELECT name,data FROM files WHERE id=?")
        .get(f.id) as { name: string; data: Buffer } | undefined;
      if (
        !local ||
        local.name !== f.name ||
        local.data.length !== f.bytes ||
        createHash("sha256")
          .update(JSON.stringify(f.name))
          .update(local.data)
          .digest("hex") !== f.id
      )
        throw Error("Содержимое согласованного вложения изменилось");
      return {
        mime_type: "application/octet-stream",
        filename: f.name,
        content_disposition: "attachment",
        body: { base64_url_content: local.data.toString("base64url") },
      };
    });
    const result = await call(
      "gmail.send_email",
      {
        from_address: d.account,
        to: d.recipient,
        subject: d.subject,
        payload: parts.length
          ? { mime_type: "multipart/mixed", parts: [plain, ...parts] }
          : plain,
        response_fields: ["id"],
      },
      true,
    );
    if (!result?.id)
      throw Error("Gmail не подтвердил идентификатор отправленного письма");
  }
  return { call, email, send };
}
