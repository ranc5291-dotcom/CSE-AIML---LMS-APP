import { useState } from "react";
import { supabase } from "../utils/supabase";
import { isLateralStudent, lastLoginOf } from "../utils/studentHelpers";

// How many cards show before the "Show all" button.
const PREVIEW_COUNT = 5;

const ROLE_META = {
  student:   { label: "Student",           icon: "🎓", badge: "bg-blue-500/20 text-blue-400",     avatar: "from-blue-500 to-violet-500" },
  faculty:   { label: "Faculty",           icon: "👨‍🏫", badge: "bg-violet-500/20 text-violet-400", avatar: "from-violet-500 to-purple-500" },
  placement: { label: "Placement Officer", icon: "💼", badge: "bg-amber-500/20 text-amber-400",   avatar: "from-amber-500 to-orange-500" },
  admin:     { label: "Admin",             icon: "🛡️", badge: "bg-rose-500/20 text-rose-400",     avatar: "from-rose-500 to-red-500" },
};

function timeAgo(date) {
  const mins = Math.floor((Date.now() - date.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? "" : "s"} ago`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function Detail({ label, children }) {
  return (
    <div className="min-w-0">
      <p className="text-[var(--color-text-muted)] text-xs mb-0.5">{label}</p>
      <div className="text-[var(--color-text-primary)] text-xs font-medium break-words">{children}</div>
    </div>
  );
}

/**
 * "New user logged in" notice for the admin dashboard.
 *
 * A new user of ANY role (student, faculty, placement, admin) appears here
 * as soon as they register and sign in. It stays here until the admin clicks
 * the tick (✓). Nothing disappears on its own, not by time and not on refresh.
 * The "seen" tick is saved in the database (profiles.admin_acknowledged), so
 * it is the same on every device and for every admin.
 *
 * Props:
 *  - users:         every profile (students + faculty + placement + admins)
 *  - loginLog:      rows from getLoginLog() (used for "Last login")
 *  - adminId:       the signed-in admin's id (their own account is never listed)
 *  - onOpenStudent: (student) => void, jumps to Student Management
 */
export default function NewUsersPanel({ users = [], loginLog = [], adminId, onOpenStudent }) {
  const [ackedIds, setAckedIds] = useState([]); // hides a card instantly after its tick
  const [busy, setBusy]         = useState(false);
  const [error, setError]       = useState("");
  const [showAll, setShowAll]   = useState(false);

  // The column exists once the SQL has been run (every profile then carries the key).
  const columnExists = users.some((u) => "admin_acknowledged" in u);

  const pending = users
    .filter((u) => u.id !== adminId && u.admin_acknowledged === false && !ackedIds.includes(u.id))
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

  const acknowledge = async (ids) => {
    if (ids.length === 0) return;
    setBusy(true);
    setError("");
    const { data, error: err } = await supabase
      .from("profiles")
      .update({ admin_acknowledged: true })
      .in("id", ids)
      .select("id");
    setBusy(false);
    if (err || !data || data.length === 0) {
      setError("Could not save the tick" + (err ? ": " + err.message : ". Check the update permission on profiles."));
      return;
    }
    setAckedIds((prev) => [...prev, ...data.map((r) => r.id)]);
  };

  // Setup note until the one-time SQL has been run.
  if (!columnExists && users.length > 0) {
    return (
      <div className="rounded-xl px-4 py-3 text-xs border bg-amber-500/10 border-amber-500/30 text-amber-400">
        New-user notices are not set up yet. Add the <span className="font-mono">admin_acknowledged</span> column to
        the <span className="font-mono">profiles</span> table (SQL is in the setup notes) and they will appear here.
      </div>
    );
  }

  // Nothing waiting: show nothing at all.
  if (pending.length === 0) return null;

  const visible = showAll ? pending : pending.slice(0, PREVIEW_COUNT);

  return (
    <div className="bg-[var(--color-bg-surface)] border border-green-500/40 rounded-2xl p-5">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
        <div className="flex items-center gap-2">
          <h3 className="text-[var(--color-text-primary)] font-semibold">🔔 New user logged in</h3>
          <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-green-500/20 text-green-400">
            {pending.length} new
          </span>
        </div>
        {pending.length > 1 && (
          <button
            onClick={() => acknowledge(pending.map((u) => u.id))}
            disabled={busy}
            className="px-3 py-1.5 bg-[var(--color-bg-surface-alt)] hover:opacity-80 disabled:opacity-50 text-[var(--color-text-secondary)] rounded-lg text-xs font-medium cursor-pointer transition-all">
            ✓ Mark all as seen
          </button>
        )}
      </div>
      <p className="text-[var(--color-text-muted)] text-xs mb-4">
        These users are new and have logged in. Each one stays here until you click ✓ to confirm you have seen it.
      </p>

      {error && (
        <div className="rounded-xl px-4 py-3 text-xs border bg-red-500/10 border-red-500/30 text-red-400 mb-3">
          {error}
        </div>
      )}

      <div className="space-y-3">
        {visible.map((u) => {
          const meta = ROLE_META[u.role] || ROLE_META.student;
          const isStudent = u.role === "student";
          const lateral = isStudent && isLateralStudent(u);
          const registered = u.created_at ? new Date(u.created_at) : null;
          const lastLogin = lastLoginOf(u, loginLog);
          const batchStart = u.admission_year || u.start_year;

          return (
            <div key={u.id} className="bg-[var(--color-bg-surface-alt)] rounded-xl p-4 border border-[var(--color-border)]">
              <div className="flex items-start gap-3 flex-wrap">
                <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${meta.avatar} flex items-center justify-center text-white font-bold text-sm flex-shrink-0`}>
                  {(u.name || "?").charAt(0)}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-2">
                    <p className="text-[var(--color-text-primary)] font-semibold text-sm">{u.name || "Unnamed"}</p>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${meta.badge}`}>
                      {meta.icon} {meta.label}
                    </span>
                    {lateral && (
                      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-cyan-500/20 text-cyan-400">
                        Lateral Entry
                      </span>
                    )}
                    <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-green-500/20 text-green-400">
                      New user logged in
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2">
                    <Detail label={isStudent ? "USN" : "ID"}>
                      {u.usn || (lateral ? "USN pending" : u.id)}
                    </Detail>
                    <Detail label="Email">
                      {u.email ? <a href={`mailto:${u.email}`} className="hover:underline">{u.email}</a> : "—"}
                    </Detail>
                    <Detail label="Phone">
                      {u.phone ? <a href={`tel:${u.phone}`} className="hover:underline">{u.phone}</a> : "—"}
                    </Detail>
                    <Detail label="Branch">{u.branch || u.dept || "CSEAIML"}</Detail>
                    {isStudent && <Detail label="Year · Semester">{u.year || "—"} · {u.sem || "—"}</Detail>}
                    {isStudent && batchStart && <Detail label="Batch">{batchStart} – {u.end_year || "—"}</Detail>}
                    {u.role === "faculty" && <Detail label="Subject">{u.subject || "—"}</Detail>}
                    {(u.role === "placement" || u.role === "admin") && u.dept && (
                      <Detail label="Department">{u.dept}</Detail>
                    )}
                    {registered && (
                      <Detail label="Registered">
                        {registered.toLocaleString()}
                        <span className="block text-[var(--color-text-muted)] font-normal">{timeAgo(registered)}</span>
                      </Detail>
                    )}
                    <Detail label="Last login">
                      {lastLogin ? new Date(lastLogin).toLocaleString() : "Never logged in"}
                    </Detail>
                  </div>
                </div>

                <div className="flex flex-col gap-2 flex-shrink-0 w-full sm:w-auto">
                  <button
                    onClick={() => acknowledge([u.id])}
                    disabled={busy}
                    title="Mark as seen"
                    className="px-3 py-1.5 bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer transition-all">
                    ✓ Seen
                  </button>
                  {isStudent && onOpenStudent && (
                    <button
                      onClick={() => onOpenStudent(u)}
                      className="px-3 py-1.5 bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)] hover:opacity-80 rounded-lg text-xs font-medium cursor-pointer transition-all">
                      Open student
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {pending.length > PREVIEW_COUNT && (
        <button
          onClick={() => setShowAll((s) => !s)}
          className="mt-3 w-full py-2 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-secondary)] rounded-xl text-xs font-medium cursor-pointer transition-all">
          {showAll ? "Show fewer" : `Show all ${pending.length}`}
        </button>
      )}
    </div>
  );
}