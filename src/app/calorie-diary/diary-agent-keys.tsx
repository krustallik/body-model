import { useCallback, useEffect, useRef, useState } from "react";
import { buildAgentPrompt, buildAgentRules, buildConnectorUrl } from "./agent-prompt";
import { AGENT_POLICY_VERSION } from "@/modules/calorie-diary/agent-policy-version";
import { DiaryDialog, localizedError, responseJson } from "./diary-shared";
import styles from "./diary.module.css";

type AgentKey = { id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; canCopy?: boolean };

// Keys for an AI agent. The page shows rules without exposing the key.
// a button makes a key when there is none yet and copies either the instruction together with the key (an agent that runs
// code) or the connector link (an app that adds a remote MCP server, such as Claude on the free plan).
// The connector prompt has no key, so it never makes one. A key made before sealed copies existed has none to copy, so its
// instruction goes out with a placeholder ("promptWithoutKey") for the key the person saved.
// "rules" copies the diary rules: no key, no address, no request, so it never makes a key.
type CopyKind = "prompt" | "connector" | "connectorPrompt" | "promptWithoutKey" | "rules";
type KeyKind = Exclude<CopyKind, "promptWithoutKey">;
const SAVED_KEY_HINT = "<збережений ключ bc_agent_…>";

// Key names are unique per profile, ignoring case and spaces. The first free "name", "name 2", "name 3"…
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
function freeName(wanted: string, keys: AgentKey[]): string {
  const taken = (candidate: string) => keys.some((key) => sameName(key.name, candidate));
  if (!taken(wanted)) return wanted;
  for (let number = 2; ; number += 1) if (!taken(`${wanted} ${number}`)) return `${wanted} ${number}`;
}

// The dialog's "No" line: what the person gets without a new key.
function noText(kind: KeyKind | null, reusedName: string | null, uk: boolean): string {
  if (kind === "prompt") {
    return reusedName !== null
      ? (uk
        ? `Ні: буде скопійовано промпт із вашим ключем «${reusedName}». Нового ключа не створюється.`
        : `No: the prompt is copied with your key “${reusedName}”. No new key is made.`)
      : (uk
        ? "Ні: буде скопійовано лише промпт без ключа. Ключ, створений до цього оновлення, не можна скопіювати знову, тож вставте в промпт ключ, який ви зберегли."
        : "No: only the prompt is copied, with no key. A key made before this update cannot be copied again, so put the key you saved into the prompt.");
  }
  return reusedName !== null
    ? (uk
      ? `Ні: буде скопійовано посилання конектора з вашим ключем «${reusedName}». Нового ключа не створюється.`
      : `No: the connector link is copied with your key “${reusedName}”. No new key is made.`)
    : (uk
      ? "Ні: посилання не копіюється. Воно містить ключ, а ключ, створений до цього оновлення, не можна скопіювати знову."
      : "No: the link is not copied. It contains a key, and a key made before this update cannot be copied again.");
}

export function AgentKeysPanel({ uk }: { uk: boolean }) {
  const [keys, setKeys] = useState<AgentKey[] | null>(null);
  const [name, setName] = useState(uk ? "ШІ-агент" : "AI agent");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<CopyKind | null>(null);
  const [confirming, setConfirming] = useState<KeyKind | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  // Copying a key again asks for the password: the key opens the diary from any device.
  const [unlocking, setUnlocking] = useState<{ kind: KeyKind; key: AgentKey } | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // The key made in this visit: pressing the button again copies the same key instead of making another one.
  const token = useRef<string | null>(null);
  const tokenKeyId = useRef<string | null>(null);
  const dateFormat = new Intl.DateTimeFormat(uk ? "uk-UA" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  const fetchKeys = useCallback(() => fetch("/api/v1/calorie-agent-keys", { cache: "no-store" })
    .then((response) => responseJson<{ keys: AgentKey[] }>(response))
    .then((body) => { setKeys(body.keys); return body.keys; }), []);

  const load = useCallback(() => fetchKeys()
    .then((list) => setName((current) => freeName(current, list)))
    .catch((caught: unknown) => setError(localizedError(caught, uk))), [fetchKeys, uk]);

  useEffect(() => {
    let current = true;
    fetch("/api/v1/calorie-agent-keys", { cache: "no-store" })
      .then((response) => responseJson<{ keys: AgentKey[] }>(response))
      .then((body) => { if (current) { setKeys(body.keys); setName((typed) => freeName(typed, body.keys)); } })
      .catch((caught: unknown) => { if (current) setError(localizedError(caught, uk)); });
    return () => { current = false; };
  }, [uk]);

  // The sealed copy of one of the person's keys, read again on demand. Nothing is kept on the page.
  async function revealToken(id: string, accountPassword: string): Promise<string> {
    const body = await responseJson<{ token: string }>(await fetch("/api/v1/calorie-agent-keys/reveal", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, password: accountPassword }),
    }));
    return body.token;
  }

  async function obtainText(kind: CopyKind, reuse?: { id: string; password: string }): Promise<string> {
    // The connector's own instruction carries no key: the link already does, and a key in the chat would serve nothing.
    // It makes no key either, so pressing it never adds one to the list.
    if (kind === "rules") return buildAgentRules();
    if (kind === "connectorPrompt") return buildAgentPrompt(window.location.origin, null);
    if (kind === "promptWithoutKey") return buildAgentPrompt(window.location.origin, SAVED_KEY_HINT);
    if (reuse) {
      const existing = await revealToken(reuse.id, reuse.password);
      return kind === "connector" ? buildConnectorUrl(window.location.origin, existing) : buildAgentPrompt(window.location.origin, existing);
    }
    if (!token.current) {
      const body = await responseJson<{ key: AgentKey & { token: string } }>(await fetch("/api/v1/calorie-agent-keys", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() }),
      }));
      token.current = body.key.token;
      tokenKeyId.current = body.key.id;
      void load();
    }
    if (kind === "connector") return buildConnectorUrl(window.location.origin, token.current);
    return buildAgentPrompt(window.location.origin, token.current);
  }

  // A key is made only when none exists yet, or when the person confirms another one. Once a key is made in this visit,
  // the same key is copied again without asking.
  async function request(kind: KeyKind) {
    if (!name.trim() || busy) return;
    const makesKey = kind !== "connectorPrompt" && token.current === null;
    if (!makesKey) { void copyText(kind); return; }
    // Ask only when the list is known to hold a key: if it has not arrived yet, read it now rather than guess.
    let known: AgentKey[];
    try {
      known = keys ?? await fetchKeys();
    } catch (caught) {
      setError(localizedError(caught, uk));
      return;
    }
    if (known.length === 0) { void copyText(kind); return; }
    setConfirming(kind);
  }

  /** True when the text was copied or put on the page. */
  async function copyText(kind: CopyKind, reuse?: { id: string; password: string }): Promise<boolean> {
    // The rules need no key name: they are the same text for everyone.
    if (kind !== "rules" && !name.trim()) return false;
    setBusy(true); setError(""); setCopied(null); setFallback(null);
    // The clipboard write starts inside the click and receives its text later, so Safari still accepts it after the request.
    const prompt = obtainText(kind, reuse);
    prompt.catch(() => undefined);
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const blob = prompt.then((text) => new Blob([text], { type: "text/plain" }));
        blob.catch(() => undefined);
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(await prompt);
      } else {
        throw new Error("clipboard_unavailable");
      }
      setCopied(kind);
      return true;
    } catch {
      try {
        // When only the copying failed, the text is put on the page so the person can select and copy it by hand.
        setFallback(await prompt);
        setError(uk ? "Браузер не дав скопіювати сам. Виділіть текст нижче й скопіюйте його." : "The browser did not allow copying. Select the text below and copy it.");
        return true;
      } catch (caught) {
        // The browser words a failed request as its own clipboard error, so the reason comes from the request itself.
        setError(localizedError(caught, uk));
        return false;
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

  // The keys come newest first. The newest one with a sealed copy is the one a "No" reuses.
  const copyable = keys?.find((key) => key.canCopy) ?? null;

  return (
    <details className={styles.agentPanel}>
      <summary>{uk ? "Ключ для ШІ-агента" : "AI agent key"}</summary>
      <p className={styles.hint}>{uk
        ? "Агент із ключем читає, додає, змінює й видаляє записи щоденника та бачить ваші норми КБЖУ й клітковини. Ключ можна видалити в будь-який час."
        : "An agent with the key reads, adds, changes and deletes diary entries and sees your calorie, macro and fibre norms. You can delete the key at any time."}</p>
      <p className={styles.hint}>{uk
        ? "Чинні правила BodyCast, версія " + AGENT_POLICY_VERSION + ". Перед роботою агент має прочитати правила й підтвердити їх. Сервер перевіряє дозволені дії та журналює зміни каталогу."
        : "Current BodyCast rules, version " + AGENT_POLICY_VERSION + ". Before working, the agent must read and accept the rules. The server checks permitted actions and audits catalog changes."}</p>
      <details>
        <summary>{uk ? "Переглянути інструкції агента" : "View agent instructions"}</summary>
        <textarea className={`${styles.agentFallback} ${styles.agentRulesPreview}`} readOnly rows={8} value={buildAgentRules()} aria-label={uk ? "Правила агента" : "Agent rules"} />
      </details>
      <ol className={styles.agentSteps}>
        <li>{uk
          ? "Агент із кодом і мережею (Claude з виконанням коду, свій бот): натисніть «Скопіювати промпт з ключем» і вставте в чат."
          : "An agent with code and network access (Claude with code execution, your own bot): press “Copy prompt with key” and paste it into the chat."}</li>
        <li>{uk
          ? "Безкоштовний Claude без коду: натисніть «Скопіювати посилання конектора», у Claude відкрийте Налаштування → Конектори → Додати користувацький конектор і вставте посилання. Потім вставте в чат «промпт для конектора» (без ключа): він підкаже агенту, як користуватися інструментами."
          : "Claude on the free plan, no code: press “Copy connector link”, open Settings → Connectors → Add custom connector in Claude and paste the link. Then paste the “connector prompt” (no key) into the chat: it tells the agent how to use the tools."}</li>
      </ol>
      <form className={styles.agentForm} onSubmit={(event) => { event.preventDefault(); void request("prompt"); }}>
        <label>{uk ? "Назва ключа" : "Key name"}<input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
        <button type="submit" className={styles.primaryButton} disabled={busy || !name.trim()}>{uk ? "Скопіювати промпт з ключем" : "Copy prompt with key"}</button>
        <button type="button" className={styles.secondaryButton} disabled={busy || !name.trim()} onClick={() => void request("connector")}>{uk ? "Скопіювати посилання конектора" : "Copy connector link"}</button>
        <button type="button" className={styles.secondaryButton} disabled={busy || !name.trim()} onClick={() => void request("connectorPrompt")}>{uk ? "Скопіювати промпт для конектора" : "Copy connector prompt"}</button>
        <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void copyText("rules")}>{uk ? "Скопіювати правила для штучного інтелекту" : "Copy AI rules"}</button>
      </form>
      {confirming && (
        <DiaryDialog
          titleId="agent-key-confirm"
          title={uk ? "Створити ще один ключ?" : "Create another key?"}
          description={uk ? "У вас уже є ключ для агента." : "You already have an agent key."}
          closeLabel={uk ? "Закрити" : "Close"}
          busy={busy}
          onClose={() => setConfirming(null)}
        >
          <p className={styles.hint}>{confirming === "prompt"
            ? (uk
              ? "Так: буде створено новий ключ, вставлено в промпт і скопійовано. Агент працюватиме з новим ключем. Старий ключ перестає бути потрібним, але лишається дійсним, доки ви його не видалите в списку нижче."
              : "Yes: a new key is made, put into the prompt and copied. The agent works with the new key. The old key is no longer needed, but it stays valid until you delete it in the list below.")
            : (uk
              ? "Так: буде створено новий ключ, вставлено в посилання і скопійовано. Старий ключ лишається дійсним, доки ви його не видалите в списку нижче."
              : "Yes: a new key is made, put into the link and copied. The old key stays valid until you delete it in the list below.")}
          </p>
          <p className={styles.hint}>{noText(confirming, copyable?.name ?? null, uk)}</p>
          <div className={styles.dialogActions}>
            <button type="button" className={styles.secondaryButton} onClick={() => {
              const kind = confirming;
              setConfirming(null);
              // No new key: copy with the newest key that has a sealed copy. Without one (keys made before sealing), the prompt
              // goes out with a placeholder; the link cannot be made without its key, so nothing is copied.
              if (copyable !== null) { setError(""); setPassword(""); setUnlocking({ kind, key: copyable }); }
              else if (kind === "prompt") void copyText("promptWithoutKey");
            }}>{uk ? "Ні" : "No"}</button>
            <button type="button" className={styles.primaryButton} data-autofocus onClick={() => {
              const kind = confirming;
              setConfirming(null);
              void copyText(kind);
            }}>{uk ? "Так, створити новий" : "Yes, create a new key"}</button>
          </div>
        </DiaryDialog>
      )}
      {unlocking && (
        <DiaryDialog
          titleId="agent-key-password"
          title={uk ? "Введіть пароль від BodyCast" : "Enter your BodyCast password"}
          description={uk ? `Ключ «${unlocking.key.name}» відкриває ваш щоденник з будь-якого пристрою.` : `The key “${unlocking.key.name}” opens your diary from any device.`}
          closeLabel={uk ? "Закрити" : "Close"}
          busy={busy}
          onClose={() => setUnlocking(null)}
        >
          <form className={styles.agentForm} onSubmit={(event) => {
            event.preventDefault();
            void copyText(unlocking.kind, { id: unlocking.key.id, password }).then((done) => { if (done) setUnlocking(null); });
          }}>
            <label>{uk ? "Пароль" : "Password"}<input type="password" autoComplete="current-password" required maxLength={128} data-autofocus value={password} onChange={(event) => setPassword(event.target.value)} /></label>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <div className={styles.dialogActions}>
              <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setUnlocking(null)}>{uk ? "Скасувати" : "Cancel"}</button>
              <button type="submit" className={styles.primaryButton} disabled={busy || password === ""}>{uk ? "Скопіювати ключ" : "Copy the key"}</button>
            </div>
          </form>
        </DiaryDialog>
      )}
      <p className={styles.hint}>{uk
        ? "Посилання конектора містить ключ: кому його дали, той читає й змінює ваш щоденник. Нікому його не показуйте. Видалення ключа вимикає і посилання, і промпт."
        : "The connector link contains the key: whoever has it reads and edits your diary. Do not share it. Deleting the key switches off both the link and the prompt."}</p>
      {copied === "prompt" && <p className={styles.agentCopied} role="status">{uk ? "Промпт скопійовано. Вставте його в чат агента." : "Prompt copied. Paste it into the agent’s chat."}</p>}
      {copied === "promptWithoutKey" && <p className={styles.agentCopied} role="status">{uk ? "Промпт скопійовано без нового ключа. Замість «збережений ключ» вставте ключ, який ви зберегли раніше." : "Prompt copied with no new key. Put the key you saved earlier in place of “saved key”."}</p>}
      {copied === "connectorPrompt" &&<p className={styles.agentCopied} role="status">{uk ? "Промпт для конектора скопійовано (без ключа). Вставте його в чат після того, як додали конектор." : "Connector prompt copied (no key). Paste it into the chat after you added the connector."}</p>}
      {copied === "rules" && <p className={styles.agentCopied} role="status">{uk ? "Правила скопійовано. Вставте їх у чат агента." : "Rules copied. Paste them into the agent’s chat before the first entry."}</p>}
      {copied === "connector" && <p className={styles.agentCopied} role="status">{uk ? "Посилання конектора скопійовано. Вставте його в Claude: Налаштування → Конектори → Додати користувацький конектор." : "Connector link copied. Paste it into Claude: Settings → Connectors → Add custom connector."}</p>}
      {fallback && <textarea className={styles.agentFallback} readOnly rows={5} value={fallback} aria-label={uk ? "Промпт для агента" : "Agent prompt"} onFocus={(event) => event.currentTarget.select()} />}
      {error && !unlocking && <p className={styles.error} role="alert">{error}</p>}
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
