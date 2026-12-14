import { useCallback, useEffect, useState, type FormEvent } from "react";
import { localizedError, responseJson } from "./diary-shared";
import styles from "./diary.module.css";

type AgentKey = { id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

const ENDPOINT = "/api/v1/agent/calorie-diary";

// Keys for an AI agent that may only add quick entries to this diary. A key is shown once; only its hash is kept.
export function AgentKeysPanel({ uk }: { uk: boolean }) {
  const [keys, setKeys] = useState<AgentKey[] | null>(null);
  const [name, setName] = useState(uk ? "ШІ-агент" : "AI agent");
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true); setError(""); setCreated(null);
    try {
      const body = await responseJson<{ key: AgentKey & { token: string } }>(await fetch("/api/v1/calorie-agent-keys", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: trimmed }),
      }));
      setCreated(body.key.token);
      await load();
    } catch (caught) {
      setError(localizedError(caught, uk));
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

  const routes = [
    ["POST", ENDPOINT, uk ? "додати запис" : "add an entry"],
    ["GET", `${ENDPOINT}?from=YYYY-MM-DD&to=YYYY-MM-DD`, uk ? "читати період" : "read a period"],
    ["GET", `${ENDPOINT}/entries/{id}`, uk ? "один запис" : "one entry"],
    ["PATCH", `${ENDPOINT}/entries/{id}`, uk ? "змінити запис" : "change an entry"],
    ["DELETE", `${ENDPOINT}/entries/{id}`, uk ? "видалити запис" : "delete an entry"],
    ["GET", `${ENDPOINT}/norms`, uk ? "норми КБЖУ і клітковини" : "calorie, macro and fibre norms"],
  ].map(([method, path, note]) => `${method.padEnd(6)} ${path}  # ${note}`).join("\n");
  const active = keys?.filter((key) => !key.revokedAt) ?? [];
  const example = `curl -X POST ${ENDPOINT} \\\n  -H "Authorization: Bearer <ключ>" \\\n  -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: $(uuidgen)" \\\n  -d '{"name":"Яблуко 100 г","caloriesKcal":52,"proteinG":0.3,"fatG":0.2,"carbsG":14,"fibreG":2.4,"mealSlot":"snack"}'`;

  return (
    <details className={styles.agentPanel}>
      <summary>{uk ? "Ключ для ШІ-агента" : "AI agent key"}</summary>
      <p className={styles.hint}>{uk
        ? "Агент із цим ключем може додавати, читати, змінювати й видаляти будь-які записи вашого щоденника та читати ваші норми КБЖУ й клітковини. Записи, які він додає, позначаються як від ШІ. Клітковину агент бачить і враховує завжди, навіть якщо в профілі її облік вимкнено. Ключ можна відкликати в будь-який час."
        : "An agent with this key can add, read, change and delete any entry in your diary, and read your calorie, macro and fibre norms. Entries it adds are marked as AI-written. The agent always sees and counts fibre, even when fibre tracking is off in your profile. You can revoke the key at any time."}</p>
      <form className={styles.agentForm} onSubmit={(event) => void create(event)}>
        <label>{uk ? "Назва ключа" : "Key name"}<input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
        <button type="submit" className={styles.primaryButton} disabled={busy || !name.trim()}>{uk ? "Згенерувати ключ" : "Generate key"}</button>
      </form>
      {created && (
        <div className={styles.agentToken} role="status">
          <p>{uk ? "Скопіюйте ключ зараз. Більше ми його не покажемо." : "Copy the key now. We will not show it again."}</p>
          <code>{created}</code>
          <button type="button" className={styles.secondaryButton} onClick={() => void navigator.clipboard?.writeText(created)}>{uk ? "Копіювати" : "Copy"}</button>
        </div>
      )}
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
      {active.length > 0 && (
        <details className={styles.agentExample}>
          <summary>{uk ? "Як це використати" : "How to use it"}</summary>
          <p className={styles.hint}>{uk ? `Запит приймає назву, КБЖУ та клітковину (fibreG, г) на порцію. Клітковина для агента обов’язкова, 0 — це справжній нуль. Без неї запис не зберігається, а агент отримує інструкцію, що саме додати. Замініть <ключ> на ключ вище.` : "The request takes a name, the macros and fibre (fibreG, g) of the portion. Fibre is required for an agent, and 0 is a real zero. Without it nothing is saved and the agent gets an instruction on what to add. Replace <ключ> with the key above."}</p>
          <pre>{example}</pre>
          <pre>{routes}</pre>
        </details>
      )}
    </details>
  );
}
