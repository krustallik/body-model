import { useCallback, useEffect, useRef, useState } from "react";
import { buildAgentPrompt, buildConnectorUrl } from "./agent-prompt";
import { localizedError, responseJson } from "./diary-shared";
import styles from "./diary.module.css";

type AgentKey = { id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

// Keys for an AI agent. A key is shown once; only its hash is kept. The page never shows the agent instruction or the key:
// a button makes a key when there is none yet and copies either the instruction together with the key (an agent that runs
// code) or the connector link (an app that adds a remote MCP server, such as Claude on the free plan).
type CopyKind = "prompt" | "connector" | "connectorPrompt";

// Key names are unique per profile, ignoring case and spaces. The first free "name", "name 2", "name 3"…
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
function freeName(wanted: string, keys: AgentKey[]): string {
  const taken = (candidate: string) => keys.some((key) => sameName(key.name, candidate));
  if (!taken(wanted)) return wanted;
  for (let number = 2; ; number += 1) if (!taken(`${wanted} ${number}`)) return `${wanted} ${number}`;
}

export function AgentKeysPanel({ uk }: { uk: boolean }) {
  const [keys, setKeys] = useState<AgentKey[] | null>(null);
  const [name, setName] = useState(uk ? "ШІ-агент" : "AI agent");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<CopyKind | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [error, setError] = useState("");
  // The key made in this visit: pressing the button again copies the same key instead of making another one.
  const token = useRef<string | null>(null);
  const tokenKeyId = useRef<string | null>(null);
  const dateFormat = new Intl.DateTimeFormat(uk ? "uk-UA" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  const load = useCallback(() => fetch("/api/v1/calorie-agent-keys", { cache: "no-store" })
    .then((response) => responseJson<{ keys: AgentKey[] }>(response))
    .then((body) => { setKeys(body.keys); setName((current) => freeName(current, body.keys)); })
    .catch((caught: unknown) => setError(localizedError(caught, uk))), [uk]);

  useEffect(() => {
    let current = true;
    fetch("/api/v1/calorie-agent-keys", { cache: "no-store" })
      .then((response) => responseJson<{ keys: AgentKey[] }>(response))
      .then((body) => { if (current) { setKeys(body.keys); setName((typed) => freeName(typed, body.keys)); } })
      .catch((caught: unknown) => { if (current) setError(localizedError(caught, uk)); });
    return () => { current = false; };
  }, [uk]);

  async function obtainText(kind: CopyKind): Promise<string> {
    if (!token.current) {
      const body = await responseJson<{ key: AgentKey & { token: string } }>(await fetch("/api/v1/calorie-agent-keys", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() }),
      }));
      token.current = body.key.token;
      tokenKeyId.current = body.key.id;
      void load();
    }
    if (kind === "connector") return buildConnectorUrl(window.location.origin, token.current);
    // The connector's own instruction carries no key: the link already does, and a key in the chat would serve nothing.
    return buildAgentPrompt(window.location.origin, kind === "connectorPrompt" ? null : token.current);
  }

  async function copyText(kind: CopyKind) {
    if (!name.trim()) return;
    setBusy(true); setError(""); setCopied(null); setFallback(null);
    // The clipboard write starts inside the click and receives its text later, so Safari still accepts it after the request.
    const prompt = obtainText(kind);
    prompt.catch(() => undefined);
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": prompt.then((text) => new Blob([text], { type: "text/plain" })) })]);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(await prompt);
      } else {
        throw new Error("clipboard_unavailable");
      }
      setCopied(kind);
    } catch (caught) {
      // The key is shown once, so when only the copying failed the text is put on the page instead of being lost.
      const text = await prompt.catch(() => null);
      if (text) {
        setFallback(text);
        setError(uk ? "Браузер не дав скопіювати сам. Виділіть текст нижче й скопіюйте його." : "The browser did not allow copying. Select the text below and copy it.");
      } else {
        setError(localizedError(caught, uk));
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(key: AgentKey) {
    if (!window.confirm(uk ? `Видалити ключ «${key.name}»? Агент і посилання конектора з ним одразу втратять доступ. Це не можна скасувати.` : `Delete the key “${key.name}”? The agent and the connector link using it lose access at once. This cannot be undone.`)) return;
    setBusy(true); setError("");
    try {
      await responseJson(await fetch("/api/v1/calorie-agent-keys", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: key.id }) }));
      // A key made in this visit and deleted now must not be copied again: the next copy makes a new one.
      if (tokenKeyId.current === key.id) { token.current = null; tokenKeyId.current = null; setCopied(null); setFallback(null); }
      await load();
    } catch (caught) {
      setError(localizedError(caught, uk));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className={styles.agentPanel}>
      <summary>{uk ? "Ключ для ШІ-агента" : "AI agent key"}</summary>
      <p className={styles.hint}>{uk
        ? "Агент із ключем читає, додає, змінює й видаляє записи щоденника та бачить ваші норми КБЖУ й клітковини. Ключ можна видалити в будь-який час."
        : "An agent with the key reads, adds, changes and deletes diary entries and sees your calorie, macro and fibre norms. You can delete the key at any time."}</p>
      <ol className={styles.agentSteps}>
        <li>{uk
          ? "Агент із кодом і мережею (Claude з виконанням коду, свій бот): натисніть «Скопіювати промпт з ключем» і вставте в чат."
          : "An agent with code and network access (Claude with code execution, your own bot): press “Copy prompt with key” and paste it into the chat."}</li>
        <li>{uk
          ? "Безкоштовний Claude без коду: натисніть «Скопіювати посилання конектора», у Claude відкрийте Налаштування → Конектори → Додати користувацький конектор і вставте посилання. Потім вставте в чат «промпт для конектора» (без ключа): він підкаже агенту, як користуватися інструментами."
          : "Claude on the free plan, no code: press “Copy connector link”, open Settings → Connectors → Add custom connector in Claude and paste the link. Then paste the “connector prompt” (no key) into the chat: it tells the agent how to use the tools."}</li>
      </ol>
      <form className={styles.agentForm} onSubmit={(event) => { event.preventDefault(); void copyText("prompt"); }}>
        <label>{uk ? "Назва ключа" : "Key name"}<input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
        <button type="submit" className={styles.primaryButton} disabled={busy || !name.trim()}>{uk ? "Скопіювати промпт з ключем" : "Copy prompt with key"}</button>
        <button type="button" className={styles.secondaryButton} disabled={busy || !name.trim()} onClick={() => void copyText("connector")}>{uk ? "Скопіювати посилання конектора" : "Copy connector link"}</button>
        <button type="button" className={styles.secondaryButton} disabled={busy || !name.trim()} onClick={() => void copyText("connectorPrompt")}>{uk ? "Скопіювати промпт для конектора" : "Copy connector prompt"}</button>
      </form>
      <p className={styles.hint}>{uk
        ? "Посилання конектора містить ключ: кому його дали, той читає й змінює ваш щоденник. Нікому його не показуйте. Видалення ключа вимикає і посилання, і промпт."
        : "The connector link contains the key: whoever has it reads and edits your diary. Do not share it. Deleting the key switches off both the link and the prompt."}</p>
      {copied === "prompt" && <p className={styles.agentCopied} role="status">{uk ? "Промпт скопійовано. Вставте в чат агента. Ключ більше не показується; повторне натискання копіює той самий ключ, доки сторінка відкрита." : "Prompt copied. Paste it into the agent’s chat. The key is not shown again; pressing a button again copies the same key while this page stays open."}</p>}
      {copied === "connectorPrompt" && <p className={styles.agentCopied} role="status">{uk ? "Промпт для конектора скопійовано (без ключа). Вставте його в чат після того, як додали конектор." : "Connector prompt copied (no key). Paste it into the chat after you added the connector."}</p>}
      {copied === "connector" && <p className={styles.agentCopied} role="status">{uk ? "Посилання конектора скопійовано. Вставте його в Claude: Налаштування → Конектори → Додати користувацький конектор." : "Connector link copied. Paste it into Claude: Settings → Connectors → Add custom connector."}</p>}
      {fallback && <textarea className={styles.agentFallback} readOnly rows={5} value={fallback} aria-label={uk ? "Промпт для агента" : "Agent prompt"} onFocus={(event) => event.currentTarget.select()} />}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {keys !== null && (
        <ul className={styles.agentKeys}>
          {keys.length === 0 && <li>{uk ? "Ключів ще немає." : "No keys yet."}</li>}
          {keys.map((key) => (
            <li key={key.id}>
              <span><strong>{key.name}</strong> <small>{uk ? "створено" : "created"} {dateFormat.format(new Date(key.createdAt))}{key.lastUsedAt ? ` · ${uk ? "востаннє" : "last used"} ${dateFormat.format(new Date(key.lastUsedAt))}` : ""}</small></span>
              <button type="button" className={styles.textButton} onClick={() => void remove(key)} disabled={busy}>{uk ? "Видалити" : "Delete"}</button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
