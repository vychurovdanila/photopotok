import { FormEvent, useState } from "react";
import {
  Contact,
  ContactType,
  createContact,
  deleteContact,
  extractError,
  updateContact,
} from "../lib/api";

const TYPE_LABELS: Record<ContactType, string> = {
  specialist: "Специалист",
  venue: "Площадка",
};

interface Props {
  contacts: Contact[];
  onChanged: () => void;
}

/** Список контактов фотографа с добавлением, оценкой и удалением. */
export default function Contacts({ contacts, onChanged }: Props) {
  const [name, setName] = useState("");
  const [type, setType] = useState<ContactType>("specialist");
  const [role, setRole] = useState("");
  const [rating, setRating] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await createContact({ name: name.trim(), type, role: role.trim() || null, rating });
      setName("");
      setRole("");
      setType("specialist");
      setRating(1);
      onChanged();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBusy(false);
    }
  }

  async function onRate(contact: Contact, rating: number) {
    setError(null);
    try {
      await updateContact(contact.id, { rating });
      onChanged();
    } catch (err) {
      setError(extractError(err));
    }
  }

  async function onDelete(contact: Contact) {
    if (!window.confirm(`Удалить контакт «${contact.name}»?`)) return;
    setError(null);
    try {
      await deleteContact(contact.id);
      onChanged();
    } catch (err) {
      setError(extractError(err));
    }
  }

  return (
    <section className="rounded-xl bg-white shadow p-6">
      <h2 className="text-lg font-semibold text-gray-900 mb-4">Мои контакты</h2>

      <form onSubmit={onAdd} className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
        <input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Имя"
          className="rounded border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <select
          value={type}
          onChange={(e) => setType(e.target.value as ContactType)}
          className="rounded border border-gray-300 px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="specialist">{TYPE_LABELS.specialist}</option>
          <option value="venue">{TYPE_LABELS.venue}</option>
        </select>
        <input
          value={role}
          onChange={(e) => setRole(e.target.value)}
          placeholder="Роль (необязательно)"
          className="rounded border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <div className="flex items-center gap-2" role="group" aria-label="Оценка контакта">
          <button
            type="button"
            onClick={() => setRating(1)}
            aria-pressed={rating > 0}
            className={`flex-1 rounded px-3 py-2 text-sm font-medium ${
              rating > 0 ? "bg-green-100 text-green-800" : "border border-gray-300 text-gray-700 hover:bg-gray-50"
            }`}
          >
            👍 Работаю
          </button>
          <button
            type="button"
            onClick={() => setRating(0)}
            aria-pressed={rating < 1}
            className={`flex-1 rounded px-3 py-2 text-sm font-medium ${
              rating < 1 ? "bg-red-100 text-red-800" : "border border-gray-300 text-gray-700 hover:bg-gray-50"
            }`}
          >
            👎 Не работаю
          </button>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-blue-600 text-white py-2 font-medium hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "…" : "Добавить"}
        </button>
      </form>

      {error && (
        <div className="mb-4 rounded bg-red-50 text-red-700 text-sm px-3 py-2">{error}</div>
      )}

      {contacts.length === 0 ? (
        <p className="text-sm text-gray-500">У вас пока нет контактов</p>
      ) : (
        <ul className="space-y-3">
          {contacts.map((c) => (
            <li
              key={c.id}
              className="flex items-start justify-between gap-3 rounded-lg bg-gray-50 border border-gray-200 p-4"
            >
              <div className="min-w-0">
                <p className="font-medium text-gray-900 truncate">{c.name}</p>
                <p className="text-xs text-gray-500">
                  {TYPE_LABELS[c.type]}
                  {c.role ? ` · ${c.role}` : ""}
                </p>
                {c.notes && <p className="text-sm text-gray-700 mt-1">{c.notes}</p>}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  title="Работаю снова"
                  onClick={() => onRate(c, 1)}
                  className={`rounded px-2 py-1 text-lg ${
                    c.rating > 0 ? "bg-green-100" : "hover:bg-gray-100"
                  }`}
                >
                  👍
                </button>
                <button
                  title="Не работаю"
                  onClick={() => onRate(c, 0)}
                  className={`rounded px-2 py-1 text-lg ${
                    c.rating < 0 ? "bg-red-100" : "hover:bg-gray-100"
                  }`}
                >
                  👎
                </button>
                <button
                  title="Удалить"
                  onClick={() => onDelete(c)}
                  className="rounded px-2 py-1 text-lg hover:bg-gray-100"
                >
                  🗑️
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
