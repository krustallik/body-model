import { getEnv } from "@/lib/env";

export type TransactionalEmail = { email: string; subject: string; text: string; html: string };

export function transactionalEmailConfigured(): boolean {
  const env = getEnv();
  return Boolean(env.BREVO_API_KEY && env.BREVO_SENDER_EMAIL && env.BREVO_SENDER_NAME);
}

export async function sendTransactionalEmail(message: TransactionalEmail): Promise<void> {
  const env = getEnv();
  if (!env.BREVO_API_KEY || !env.BREVO_SENDER_EMAIL || !env.BREVO_SENDER_NAME) {
    throw new Error("Transactional email provider is not configured");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": env.BREVO_API_KEY,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: env.BREVO_SENDER_EMAIL, name: env.BREVO_SENDER_NAME },
        to: [{ email: message.email }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
      }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Transactional email provider rejected the request (${response.status})`);
  } finally {
    clearTimeout(timeout);
  }
}
