import { getEnv } from "@/lib/env";
import { sendTransactionalEmail, transactionalEmailConfigured } from "@/lib/transactional-email";
import { consumeApplicationAuthLimit } from "./rate-limit";

export type AuthEmailPurpose = "verify" | "reset" | "change";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function letterHtml(title: string, body: string): string {
  return `<!doctype html><html lang="uk"><body style="margin:0;background:#080b0a;color:#eef4f1;font-family:Arial,sans-serif;padding:24px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center"><table role="presentation" width="100%" style="max-width:520px;background:#111817;border:1px solid #31413c;border-radius:18px;padding:28px"><tr><td><p style="margin:0;color:#54c6a0;font-weight:700;letter-spacing:.12em">BODYCAST</p><h1 style="font-size:24px;margin:24px 0 10px">${escapeHtml(title)}</h1>${body}</td></tr></table></td></tr></table></body></html>`;
}

function messageFor(purpose: AuthEmailPurpose, code: string) {
  const label = purpose === "verify"
    ? "Підтвердження email"
    : purpose === "change"
      ? "Підтвердження зміни пароля"
      : "Відновлення пароля";
  const safeCode = escapeHtml(code);
  return {
    subject: `BodyCast — ${label}`,
    text: `${label}. Код: ${code}. Він діє 5 хвилин і може бути використаний один раз. Якщо ви не запитували цей лист, проігноруйте його.`,
    html: letterHtml(label, `<p style="color:#a9b8b2;line-height:1.6">Введіть цей код у BodyCast. Він діє 5 хвилин і може бути використаний один раз.</p><p style="font-size:34px;letter-spacing:.25em;font-weight:700;background:#182421;padding:18px;border-radius:12px;text-align:center">${safeCode}</p><p style="color:#82928c;font-size:13px;line-height:1.5">Якщо ви не виконували цю дію, проігноруйте лист. Не пересилайте код іншим людям.</p>`),
  };
}

export async function sendAuthEmail(input: { email: string; code: string; purpose: AuthEmailPurpose }) {
  const env = getEnv();
  if (!transactionalEmailConfigured()) {
    throw new Error("Transactional email provider is not configured");
  }
  const recipientLimit = await consumeApplicationAuthLimit(
    `bodycast:brevo:recipient:${input.email.trim().toLowerCase()}`,
    86_400,
    env.AUTH_EMAIL_RECIPIENT_DAILY_LIMIT,
  );
  if (!recipientLimit.allowed) throw new Error("Transactional email recipient daily limit has been reached");
  await takeDailyQuota();
  const message = messageFor(input.purpose, input.code);
  await sendTransactionalEmail({ email: input.email, ...message });
}

/** All letters of the site share one daily number, because the mail service counts them together. */
async function takeDailyQuota(): Promise<void> {
  const quota = await consumeApplicationAuthLimit(
    `bodycast:brevo:daily:${new Date().toISOString().slice(0, 10)}`,
    86_400,
    getEnv().AUTH_EMAIL_DAILY_LIMIT,
  );
  if (!quota.allowed) throw new Error("Transactional email daily quota has been reached");
}

/** A letter about a change of access. It has its own limit per person, so it never uses up the letters with codes. */
export async function sendSecurityEmail(email: string, letter: { title: string; lines: string[] }): Promise<void> {
  const limit = await consumeApplicationAuthLimit(`bodycast:brevo:security:${email.trim().toLowerCase()}`, 86_400, 10);
  if (!limit.allowed) return;
  await takeDailyQuota();
  await sendTransactionalEmail({
    email,
    subject: `BodyCast — ${letter.title}`,
    text: `${letter.title}. ${letter.lines.join(" ")}`,
    html: letterHtml(letter.title, letter.lines.map((line) => `<p style="color:#a9b8b2;line-height:1.6">${escapeHtml(line)}</p>`).join("")),
  });
}
