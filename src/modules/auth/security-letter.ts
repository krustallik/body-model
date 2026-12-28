import { prisma } from "@/lib/db/prisma";
import { transactionalEmailConfigured } from "@/lib/transactional-email";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { sendSecurityEmail } from "./email";
import { runAuthEmailFlow } from "./email-flow";

export type SecurityEvent =
  | { kind: "sign-in"; userAgent: string | null }
  | { kind: "password-changed"; keysRevoked: boolean }
  | { kind: "phone-key" | "agent-key"; name: string };

/** "Chrome, Windows" from a User-Agent header. Unknown parts are left out rather than guessed. */
export function deviceName(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const browser = /Edg(?:A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\//.test(ua) ? "Opera"
      : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
        : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
          : /Safari\//.test(ua) ? "Safari" : null;
  const system = /iPhone/.test(ua) ? "iPhone"
    : /iPad/.test(ua) ? "iPad"
      : /Android/.test(ua) ? "Android"
        : /Windows/.test(ua) ? "Windows"
          : /Macintosh/.test(ua) ? "Mac"
            : /Linux/.test(ua) ? "Linux" : null;
  return [browser, system].filter(Boolean).join(", ") || "невідомий пристрій";
}

export function securityLetter(event: SecurityEvent, now: Date, timeZone: string): { title: string; lines: string[] } {
  const at = new Intl.DateTimeFormat("uk-UA", { dateStyle: "long", timeStyle: "short", timeZone }).format(now);
  switch (event.kind) {
    case "sign-in": return {
      title: "Новий вхід",
      lines: [
        `У ваш акаунт увійшли: ${deviceName(event.userAgent)}, ${at}.`,
        "Якщо це ви, нічого робити не треба. Якщо ні, змініть пароль і там само позначте «Вимкнути ключі телефону та ШІ».",
      ],
    };
    case "password-changed": return {
      title: "Пароль змінено",
      lines: [
        `Пароль вашого акаунта змінено: ${at}. На всіх пристроях треба увійти знову.${event.keysRevoked ? " Ключі телефону та ШІ вимкнено." : ""}`,
        "Якщо це не ви, відразу відновіть пароль на сторінці входу: «Забули пароль?».",
      ],
    };
    default: return {
      title: event.kind === "phone-key" ? "Новий ключ телефону" : "Новий ключ ШІ",
      lines: [
        `У вашому акаунті створено ключ «${event.name}»: ${at}. ${event.kind === "phone-key"
          ? "З ним телефон надсилає ваші дані." : "З ним ШІ читає й змінює щоденник харчування."}`,
        "Якщо це не ви, видаліть цей ключ на сайті та змініть пароль.",
      ],
    };
  }
}

/** Tells the person about a change of access. It is sent after the response, and a failed letter never fails the action. */
export async function notifyAboutSecurity(user: { email: string } | { userId: string }, event: SecurityEvent): Promise<void> {
  if (!transactionalEmailConfigured()) return;
  const now = new Date();
  await runAuthEmailFlow(`security-${event.kind}`, async () => {
    const email = "email" in user ? user.email
      : (await prisma.user.findUnique({ where: { id: user.userId }, select: { email: true } }))?.email;
    if (email) await sendSecurityEmail(email, securityLetter(event, now, DEFAULT_TIME_ZONE));
  });
}
