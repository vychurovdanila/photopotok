import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Contacts from "../components/Contacts";
import Inbox from "../components/Inbox";
import ProfileSettings from "../components/ProfileSettings";
import Search from "../components/Search";
import {
  clearToken,
  Contact,
  extractError,
  getContacts,
  getMe,
  User,
} from "../lib/api";

const ROLE_LABELS: Record<string, string> = {
  photographer: "Фотограф",
  specialist: "Специалист",
  venue: "Площадка",
  admin: "Администратор",
};

export default function Dashboard() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadContacts = useCallback(() => {
    getContacts()
      .then(setContacts)
      .catch((err) => setError(extractError(err)));
  }, []);

  useEffect(() => {
    let active = true;
    getMe()
      .then((u) => {
        if (active) setUser(u);
      })
      .catch((err) => {
        if (active) setError(extractError(err));
      });
    return () => {
      active = false;
    };
  }, []);

  // Контакты грузим только для фотографа (у остальных ролей приватной базы нет).
  useEffect(() => {
    if (user?.role === "photographer") loadContacts();
  }, [user, loadContacts]);

  const isPhotographer = user?.role === "photographer";
  // Продукты/график/исключения доступны всем «исполнительным» ролям.
  const canManageProfile =
    user?.role === "photographer" ||
    user?.role === "specialist" ||
    user?.role === "venue";
  // Входящие заявки — только для специалиста/площадки (они получают заявки).
  const canReceiveBookings = user?.role === "specialist" || user?.role === "venue";

  function onLogout() {
    clearToken();
    navigate("/login");
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <header className="bg-white shadow">
        <div className="mx-auto max-w-5xl px-4 py-4 flex items-center justify-between">
          <div className="flex items-baseline gap-3">
            <h1 className="text-xl font-bold text-gray-900">Photopotok</h1>
            {user && (
              <span className="text-sm text-gray-500 hidden sm:inline">
                {user.email} · {ROLE_LABELS[user.role] ?? user.role}
              </span>
            )}
          </div>
          <button
            onClick={onLogout}
            className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            Выйти
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8">
        {error && (
          <div className="mb-6 rounded bg-red-50 text-red-700 text-sm px-3 py-2">{error}</div>
        )}

        {user && !error && (
          <p className="mb-6 text-sm text-gray-600">
            Вы вошли как <span className="font-medium">{user.email}</span> (
            {ROLE_LABELS[user.role] ?? user.role})
          </p>
        )}

        {isPhotographer && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Contacts contacts={contacts} onChanged={loadContacts} />
            <Search />
          </div>
        )}

        {canManageProfile && user && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
            <ProfileSettings userId={user.id} />
            {canReceiveBookings && <Inbox />}
          </div>
        )}

        {user && !canManageProfile && (
          <p className="text-sm text-gray-500">
            Для вашей роли интерфейс в разработке
          </p>
        )}
      </main>
    </div>
  );
}
