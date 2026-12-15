import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { buildAgentPrompt } from "./agent-prompt";
import { localizedError, responseJson } from "./diary-shared";
import styles from "./diary.module.css";

type AgentKey = { id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

// Keys for an AI agent. A key is shown once; only its hash is kept. The page never shows the agent instruction:
// one button makes a key when there is none yet and copies the instruction together with that key.
export function AgentKeysPanel({ uk }: { uk: boolean }) {
  const [keys, setKeys] = useState<AgentKey[] | null>(null);
  const [name, setName] = useState(uk ? "ШІ-агент" : "AI agent");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState<string | null>(null);
  const [error, setError] = useState("");
  // The key made in this visit: pressing the button again copies the same key instead of making another one.
  const token = useRef<string | null>(null);
  const dateFormat = new Intl.DateTimeFormat(uk ? "uk-UA" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  const load = useCallback(() => fetch("/api/v1/calorie-agent-keys", { cache: "no-store" })
    .then((response) => responseJson<{ keys: AgentKey[] }>(response))
    .then((body) => setKeys(body.keys))
    .catch((caught: unknown) => setError(localizedError(caught, uk))), [uk]);

  useEffect(() => {
    let current = true;
    fetch("/api/v1/calorie-agent-keys", { cache: "no-store" })
      .then((response) => responseJson<{ keys: AgentKey[] }>(response))
      .then((body) => { if (current) setKeys(body.keys); })
      .catch((caught: unknown) => { if (current) setError(localizedError(caught, uk)); });
    return () => { current = false; };
  }, [uk]);

  async function obtainPrompt(): Promise<string> {
    if (!token.current) {
      const body = await responseJson<{ key: AgentKey & { token: string } }>(await fetch("/api/v1/calorie-agent-keys", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() }),
      }));
      token.current = body.key.token;
      void load();
    }
    return buildAgentPrompt(window.location.origin, token.current);
  }

  async function copyPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true); setError(""); setCopied(false); setFallback(null);
    // The clipboard write starts inside the click and receives its text later, so Safari still accepts it after the request.
    const prompt = obtainPrompt();
    prompt.catch(() => undefined);
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": prompt.then((text) => new Blob([text], { type: "text/plain" })) })]);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(await prompt);
      } else {
        throw new Error("clipboard_unavailable");
      }
      setCopied(true);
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

  async function revoke(key: AgentKey) {
    if (!window.confirm(uk ? `Відкликати ключ «${key.name}»? Агент втратить доступ.` : `Revoke the key “${key.name}”? The agent loses access.`)) return;
    setBusy(true); setError("");
    try {
      await responseJson(await fetch("/api/v1/calorie-agent-keys", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: key.id }) }));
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
        ? "Агент із ключем читає, додає, змінює й видаляє записи щоденника та бачить ваші норми КБЖУ й клітковини. Ключ можна відкликати в будь-який час."
        : "An agent with the key reads, adds, changes and deletes diary entries and sees your calorie, macro and fibre norms. You can revoke the key at any time."}</p>
      <ol className={styles.agentSteps}>
        <li>{uk ? "Натисніть кнопку: вона створить ключ і скопіює готовий промпт разом із ним." : "Press the button: it makes a key and copies a ready prompt together with it."}</li>
        <li>{uk ? "Вставте це в чат свого агента. Більше нічого не потрібно." : "Paste it into your agent’s chat. Nothing else is needed."}</li>
      </ol>
      <form className={styles.agentForm} onSubmit={(event) => void copyPrompt(event)}>
        <label>{uk ? "Назва ключа" : "Key name"}<input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
        <button type="submit" className={styles.primaryButton} disabled={busy || !name.trim()}>{uk ? "Скопіювати промпт з ключем" : "Copy prompt with key"}</button>
      </form>
      {copied && <p className={styles.agentCopied} role="status">{uk ? "Скопійовано. Вставте в чат агента. Ключ більше не показується; повторне натискання копіює той самий ключ, доки сторінка відкрита." : "Copied. Paste it into the agent’s chat. The key is not shown again; pressing the button again copies the same key while this page stays open."}</p>}
      {fallback && <textarea className={styles.agentFallback} readOnly rows={5} value={fallback} aria-label={uk ? "Промпт для агента" : "Agent prompt"} onFocus={(event) => event.currentTarget.select()} />}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {keys !== null && (
        <ul className={styles.agentKeys}>
          {keys.length === 0 && <li>{uk ? "Ключів ще немає." : "No keys yet."}</li>}
          {keys.map((key) => (
            <li key={key.id}>
              <span><strong>{key.name}</strong> <small>{uk ? "створено" : "created"} {dateFormat.format(new Date(key.createdAt))}{key.lastUsedAt ? ` · ${uk ? "востаннє" : "last used"} ${dateFormat.format(new Date(key.lastUsedAt))}` : ""}</small></span>
              {key.revokedAt
                ? <small>{uk ? "відкликано" : "revoked"}</small>
                : <button type="button" className={styles.textButton} onClick={() => void revoke(key)} disabled={busy}>{uk ? "Відкликати" : "Revoke"}</button>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
