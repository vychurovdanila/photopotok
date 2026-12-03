import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { clearToken, extractError, getMe, User } from "../lib/api";

const ROLE_LABELS: Record<string, string> = {
  photographer: "Фотограф",
  specialist: "Специалист",
  venue: "Площадка",
  admin: "Администратор",
};

export default function Dashboard() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  function onLogout() {
    clearToken();
    navigate("/login");
  }

  return (
    <div className="min-h-screen bg-gray-100 px-4 py-10">
      <div className="mx-auto max-w-2xl bg-white rounded-xl shadow p-8">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-2xl font-bold text-gray-900">Photopotok</h1>
          <button
            onClick={onLogout}
            className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            Выйти
          </button>
        </div>

        <p className="text-lg text-gray-800">Dashboard</p>

        {error && (
          <div className="mt-4 rounded bg-red-50 text-red-700 text-sm px-3 py-2">{error}</div>
        )}

        {user && (
          <div className="mt-4 space-y-1 text-sm text-gray-700">
            <p>
              Вы вошли как <span className="font-medium">{user.email}</span>
            </p>
            <p>
              Роль: <span className="font-medium">{ROLE_LABELS[user.role] ?? user.role}</span>
            </p>
            <p>
              Статус: <span className="font-medium">{user.status}</span>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
