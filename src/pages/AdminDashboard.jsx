import * as XLSX from "xlsx";
import { useState, useEffect, useRef, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useAuth, getAllStudents, getAllFaculty, getAllPlacement, getAllAdmins } from "../context/AuthContext";
import { useLMS } from "../context/LMSContext";
import Sidebar from "../components/Sidebar";
import Navbar from "../components/Navbar";
import StudentRecords, { logStatusEvent } from "../components/StudentRecords";
import { isLateralStudent, lastLoginOf } from "../utils/studentHelpers";
import { useLiveRefresh } from "../utils/useLiveRefresh";
import {
  getAllUserRoles, getEventRegistrationSummary, getAllEventRegistrations, deleteEventRegistration,
  getStudentsByYearSem, getCatalogSubjects, getAttendanceForYearSem, saveAttendanceBulk, getMarksForYearSem,
} from "../utils/supabase";
import {
  parseAttendanceFile, suggestSubjectMappings, buildStudentIndex, findStudent,
  buildAttendanceTemplate, labelKey,
} from "../utils/attendanceImport";
import { sendNotification } from "../utils/api";
import NewUsersPanel from "../components/NewUsersPanel";

const TABS = ["Overview", "Student Management", "Student Records", "Marks & Attendance", "Faculty", "Placement & Admin", "Roles & Access", "Complaints", "Events", "Announcements", "Notice Board", "Gallery"];
const ALL_ROLES = ["student", "faculty", "admin", "placement"];
const ROLE_LABELS_MAP = { student: "Student", faculty: "Faculty", admin: "Admin", placement: "Placement" };
const SEM_SEQUENCE = [
  { year: "1st Year", sem: "Sem 1" }, { year: "1st Year", sem: "Sem 2" },
  { year: "2nd Year", sem: "Sem 3" }, { year: "2nd Year", sem: "Sem 4" },
  { year: "3rd Year", sem: "Sem 5" }, { year: "3rd Year", sem: "Sem 6" },
  { year: "4th Year", sem: "Sem 7" }, { year: "4th Year", sem: "Sem 8" },
];

const STATUS_COLORS = {
  active: "bg-green-500/20 text-green-400",
  detained: "bg-amber-500/20 text-amber-400",
  dropout: "bg-red-500/20 text-red-400",
  transferred: "bg-blue-500/20 text-blue-400",
};
const STATUS_LABELS = { active: "Active", detained: "Detained", dropout: "Dropout", transferred: "Transferred" };

const TAG_OPTIONS = ["Exam", "Event", "Assignment", "Notice", "Holiday"];

const SORT_OPTIONS = [
  { key: "name", label: "Name" },
  { key: "usn",  label: "USN" },
  { key: "sem",  label: "Semester" },
  { key: "status", label: "Status" },
];

// Notice targeting — every semester the Notice Board can send to,
// independent of the Student Management / Events filters above.
const SEM_OPTIONS = ["Sem 1", "Sem 2", "Sem 3", "Sem 4", "Sem 5", "Sem 6", "Sem 7", "Sem 8"];

// Sem label -> Year label, derived from SEM_SEQUENCE (used to filter/show
// year on the Events tab, since event_registrations only stores semester).
const SEM_TO_YEAR_MAP = Object.fromEntries(SEM_SEQUENCE.map(({ year, sem }) => [sem, year]));

// Lateral entry students join directly in 2nd year. The entry type is saved on
// the profile at registration (entry_type = "lateral"); older students have none
// and count as regular.
// isLateralStudent / lastLoginOf come from ../utils/studentHelpers (profiles.entry_type / last_login_at).

// Attachments (announcements) — which file names should render as an image preview.
const isImageFile = (nameOrUrl) => /\.(png|jpe?g|webp|gif)$/i.test(nameOrUrl || "");

// ══════════════════════════════════════════════════════════
// MARKS & ATTENDANCE (Admin)
//  - Attendance: editable (saved via saveAttendanceBulk, same path faculty uses)
//  - Marks: READ-ONLY — admin cannot edit marks
// ══════════════════════════════════════════════════════════
function MarksAttendancePanel({ adminId }) {
  const [year, setYear] = useState(SEM_SEQUENCE[0].year);
  const [sem, setSem]   = useState(SEM_SEQUENCE[0].sem);
  const [view, setView] = useState("Attendance");
  const [search, setSearch] = useState("");

  const [students, setStudents]       = useState([]);
  const [subjects, setSubjects]       = useState([]);
  const [attRows, setAttRows]         = useState([]);
  const [assessments, setAssessments] = useState([]);
  const [marks, setMarks]             = useState([]);
  const [loading, setLoading]         = useState(true);
  const [reloadKey, setReloadKey]     = useState(0);

  const [attSubjectFilter, setAttSubjectFilter] = useState("all");
  const [markSubjectId, setMarkSubjectId]       = useState("");

  // edits: key "studentId|subjectId" -> { a: "12", t: "20" } (only changed cells)
  const [edits, setEdits]       = useState({});
  const [confirmRows, setConfirmRows] = useState(null);
  const [saving, setSaving]     = useState(false);
  const [msg, setMsg]           = useState(null); // { type: "ok" | "err", text }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setEdits({});
    Promise.all([
      getStudentsByYearSem(year, sem),
      getCatalogSubjects(year, sem),
      getAttendanceForYearSem(year, sem),
      getMarksForYearSem(year, sem),
    ]).then(([st, sub, att, mk]) => {
      if (cancelled) return;
      setStudents((st || []).slice().sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))));
      setSubjects(sub || []);
      setAttRows(att || []);
      setAssessments(mk.assessments || []);
      setMarks(mk.marks || []);
      setAttSubjectFilter("all");
      setMarkSubjectId(sub?.[0]?.id != null ? String(sub[0].id) : "");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [year, sem, reloadKey]);

  const attMap = useMemo(() => {
    const m = {};
    attRows.forEach((r) => { m[`${r.student_id}|${r.subject_id}`] = r; });
    return m;
  }, [attRows]);

  const markMap = useMemo(() => {
    const m = {};
    marks.forEach((r) => { m[`${r.student_id}|${r.assessment_id}`] = r; });
    return m;
  }, [marks]);

  const filteredStudents = students.filter((s) => {
    const q = search.trim().toLowerCase();
    return !q || s.name?.toLowerCase().includes(q) || (s.usn || s.id)?.toLowerCase().includes(q);
  });

  const visibleSubjects = attSubjectFilter === "all"
    ? subjects
    : subjects.filter((s) => String(s.id) === attSubjectFilter);

  const originalOf = (key) => {
    const row = attMap[key];
    return row
      ? { a: String(row.attended_classes ?? 0), t: String(row.total_classes ?? 0) }
      : { a: "", t: "" };
  };

  const cellOf = (key) => edits[key] || originalOf(key);

  const setCell = (key, field, raw) => {
    const value = raw.replace(/\D/g, "").slice(0, 4);
    setEdits((prev) => {
      const copy = { ...prev };
      const apply = (k, patch) => {
        const orig = originalOf(k);
        const next = { ...(copy[k] || orig), ...patch };
        if (next.a === orig.a && next.t === orig.t) delete copy[k];
        else copy[k] = next;
      };
      if (field === "t") {
        // total classes is per-subject, so copy it to every student
        const subjectId = key.split("|")[1];
        students.forEach((st) => apply(`${st.id}|${subjectId}`, { t: value }));
      } else {
        apply(key, { a: value });
      }
      return copy;
    });
    setMsg(null);
  };
  // ── Bulk upload (PDF or Excel/CSV) ──────────────────────────────
  // 1. parseAttendanceFile reads the file into "sources" (one per Excel sheet,
  //    or one per subject column of the PDF table).
  // 2. The admin reviews/changes which LMS subject each source belongs to.
  // 3. applyImport loads the values into the table (amber cells) — nothing is
  //    saved until "Save Attendance" is clicked.
  const fileRef = useRef(null);
  const [importPlan, setImportPlan] = useState(null); // { fileName, kind, sem, period, sources, mapping }
  const [parsing, setParsing]       = useState(false);

  const mapStorageKey = `attendance-label-map:${sem}`;
  const readSavedMap = () => {
    try { return JSON.parse(localStorage.getItem(mapStorageKey) || "{}"); } catch { return {}; }
  };
  const writeSavedMap = (obj) => {
    try { localStorage.setItem(mapStorageKey, JSON.stringify(obj)); } catch { /* storage unavailable */ }
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setParsing(true);
    setMsg(null);
    try {
      const parsed = await parseAttendanceFile(file, XLSX);
      const mapping = suggestSubjectMappings(
        parsed.sources, subjects, readSavedMap(),
        attSubjectFilter !== "all" ? attSubjectFilter : null
      );
      setImportPlan({ fileName: file.name, ...parsed, mapping });
    } catch (err) {
      setMsg({ type: "err", text: "Could not read the file: " + err.message });
    }
    setParsing(false);
  };

  const setSourceSubject = (si, value) =>
    setImportPlan((p) => ({ ...p, mapping: { ...p.mapping, [si]: value === "" ? undefined : value } }));

  const importWarnings = useMemo(() => {
    if (!importPlan) return { semMismatch: false, duplicates: false, mappedCount: 0 };
    const chosen = Object.entries(importPlan.mapping)
      .filter(([si, id]) => id !== undefined && importPlan.sources[Number(si)]?.rows.length)
      .map(([, id]) => String(id));
    const semNum = Number(String(sem).replace(/\D/g, ""));
    return {
      semMismatch: importPlan.sem != null && importPlan.sem !== semNum,
      duplicates: new Set(chosen).size !== chosen.length,
      mappedCount: chosen.length,
    };
  }, [importPlan, sem]);

  // Registered students that the file has no (usable) row for, per mapped subject —
  // shown in the review step so nobody is silently left out.
  const importReview = useMemo(() => {
    if (!importPlan) return [];
    const idx = buildStudentIndex(students);
    const out = [];
    importPlan.sources.forEach((src, si) => {
      const subjId = importPlan.mapping[si];
      if (subjId === undefined || !src.rows.length) return;
      const sub = subjects.find((x) => String(x.id) === String(subjId));
      if (!sub) return;
      const hit = new Set();
      src.rows.forEach((r) => { const st = findStudent(r, idx); if (st) hit.add(st.id); });
      out.push({
        label: src.label,
        subjectName: sub.subject_code || sub.subject_name,
        missing: students.filter((st) => !hit.has(st.id)),
      });
    });
    return out;
  }, [importPlan, students, subjects]);

  const applyImport = () => {
    if (!importPlan) return;
    const idx = buildStudentIndex(students);
    const found = {};
    const imported = [];
    const skippedCols = [];
    const notLoaded = []; // { who, subject, reason } — everyone who did NOT get attendance loaded
    const saved = readSavedMap();

    importPlan.sources.forEach((src, si) => {
      const subjId = importPlan.mapping[si];
      if (subjId === undefined || !src.rows.length) return;
      const sub = subjects.find((s) => String(s.id) === String(subjId));
      if (!sub) return;
      saved[labelKey(src.label)] = sub.id; // remember for next time
      const subjLabel = sub.subject_code || sub.subject_name;

      const hit = new Set();
      let count = 0;
      src.rows.forEach((r) => {
        const who = `${r.name || "Unknown"} (${r.usn || "no USN"})`;
        const st = findStudent(r, idx);
        if (!st) {
          notLoaded.push({ who, subject: subjLabel, reason: `Not registered in ${year} · ${sem} (no student matches this USN or name)` });
          return;
        }
        hit.add(st.id);
        const a = r.attended, t = r.total;
        if (!Number.isInteger(a) || !Number.isInteger(t)) {
          notLoaded.push({ who: `${st.name} (${st.usn || st.id})`, subject: subjLabel, reason: "Attended or total classes is missing or not a whole number" });
          return;
        }
        if (a < 0 || t < 0) {
          notLoaded.push({ who: `${st.name} (${st.usn || st.id})`, subject: subjLabel, reason: "Attended or total classes is negative" });
          return;
        }
        if (a > t) {
          notLoaded.push({ who: `${st.name} (${st.usn || st.id})`, subject: subjLabel, reason: `Attended (${a}) is more than total (${t})` });
          return;
        }
        found[`${st.id}|${sub.id}`] = { a: String(a), t: String(t) };
        count++;
      });

      // registered students that have no row for this subject in the file
      students.filter((st) => !hit.has(st.id)).forEach((st) => {
        notLoaded.push({ who: `${st.name} (${st.usn || st.id})`, subject: subjLabel, reason: "No attendance for this subject in the file (existing value kept)" });
      });

      imported.push(`${subjLabel} (${count})`);
    });
    writeSavedMap(saved);

    importPlan.sources.forEach((src, si) => {
      if (importPlan.mapping[si] === undefined) {
        skippedCols.push(`${src.label}: ${src.rows.length ? "skipped (no subject chosen)" : (src.note || "no attendance data")}`);
      }
    });

    setEdits((prev) => {
      const copy = { ...prev };
      Object.entries(found).forEach(([key, v]) => {
        const o = originalOf(key);
        if (v.a === o.a && v.t === o.t) delete copy[key];
        else copy[key] = v;
      });
      return copy;
    });

    const count = Object.keys(found).length;
    setMsg({
      type: count > 0 ? "ok" : "err",
      text: count > 0
        ? `Loaded ${count} entr${count === 1 ? "y" : "ies"} from ${importPlan.fileName}: ${imported.join(", ")}. Review, then click Save Attendance.`
        : `No entries were loaded from ${importPlan.fileName}.`,
      notLoaded,
      skippedCols,
    });
    setImportPlan(null);
  };

  const downloadTemplate = () => {
    const wb = buildAttendanceTemplate(XLSX, students, subjects);
    XLSX.writeFile(wb, `Attendance_Template_${String(sem).replace(/\s+/g, "_")}.xlsx`);
  };

  const dirtyCount = Object.keys(edits).length;

  const prepareSave = () => {
    const rows = [];
    for (const [key, v] of Object.entries(edits)) {
      const [studentId, subjectId] = key.split("|");
      if (v.a === "" && v.t === "") continue;
      if (v.t === "") {
        setMsg({ type: "err", text: "Enter total classes (or clear attended) before saving." });
        return;
      }
      const attended = v.a === "" ? 0 : Number(v.a);
      const total = Number(v.t);
      if (attended > total) {
        const stu = students.find((s) => s.id === studentId);
        setMsg({ type: "err", text: `Attended classes can't be more than total classes (${stu?.name || studentId}).` });
        return;
      }
      const subj = subjects.find((s) => String(s.id) === subjectId);
      rows.push({
        studentId, subjectId: subj ? subj.id : subjectId,
        year, semLabel: sem,
        attendedClasses: attended, totalClasses: total,
      });
    }
    if (rows.length === 0) { setMsg({ type: "err", text: "Nothing to save." }); return; }
    setConfirmRows(rows);
  };

  // Tells each student whose attendance changed (push notification to their phone).
  // Students with the same subject list share one request, so a bulk upload sends only a few.
  const notifyAttendanceUpdated = (rows) => {
    try {
      const perStudent = new Map();
      rows.forEach((r) => {
        const sub = subjects.find((x) => String(x.id) === String(r.subjectId));
        const label = sub ? (sub.subject_code || sub.subject_name) : null;
        if (!label) return;
        if (!perStudent.has(r.studentId)) perStudent.set(r.studentId, new Set());
        perStudent.get(r.studentId).add(label);
      });
      const groups = new Map();
      perStudent.forEach((set, studentId) => {
        const labels = [...set].sort();
        const key = labels.join("|");
        if (!groups.has(key)) groups.set(key, { labels, ids: [] });
        groups.get(key).ids.push(studentId);
      });
      groups.forEach(({ labels, ids }) => {
        sendNotification({
          title: "Attendance updated",
          body: "Your attendance was updated for " + labels.join(", ") + " (" + sem + "). Open the app to see it.",
          url: "/student",
          userIds: ids,
        }).catch((err) => console.warn("Attendance notification failed:", err?.message || err));
      });
    } catch (err) {
      console.warn("Attendance notification failed:", err?.message || err);
    }
  };

  const executeSave = async () => {
    if (!confirmRows) return;
    setSaving(true);
    const result = await saveAttendanceBulk(confirmRows, adminId);
    setSaving(false);
    if (result.ok) {
      notifyAttendanceUpdated(confirmRows);
      setMsg({ type: "ok", text: `✅ Saved attendance for ${result.count} entr${result.count === 1 ? "y" : "ies"}.` });
      setConfirmRows(null);
      setReloadKey((k) => k + 1);
      setTimeout(() => setMsg(null), 4000);
    } else {
      setConfirmRows(null);
      setMsg({ type: "err", text: "Failed to save: " + result.error });
    }
  };

  const pctOf = (a, t) => {
    const an = Number(a), tn = Number(t);
    return tn > 0 ? Math.round((an / tn) * 100) : null;
  };
  const pctClass = (p) =>
    p === null ? "text-[var(--color-text-muted)]" : p >= 75 ? "text-green-400" : p >= 60 ? "text-amber-400" : "text-red-400";

  // Marks view data — one subject at a time
  const markSubject = subjects.find((s) => String(s.id) === markSubjectId);
  const markAssessments = assessments.filter((a) => {
    if (String(a.subject_id) !== markSubjectId) return false;
    const limit = a.subjects?.num_internals;
    return !(limit && a.assessment_number > limit);
  });

  const selectCls = "bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer";

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap gap-3 items-end">
          <div>
            <label className="text-[var(--color-text-secondary)] text-xs block mb-1">Year</label>
            <select value={year} className={selectCls}
              onChange={(e) => {
                const y = e.target.value;
                setYear(y);
                setSem(SEM_SEQUENCE.find((s) => s.year === y)?.sem);
              }}>
              {["1st Year", "2nd Year", "3rd Year", "4th Year"].map((y) => <option key={y}>{y}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[var(--color-text-secondary)] text-xs block mb-1">Semester</label>
            <select value={sem} onChange={(e) => setSem(e.target.value)} className={selectCls}>
              {SEM_SEQUENCE.filter((s) => s.year === year).map((s) => <option key={s.sem}>{s.sem}</option>)}
            </select>
          </div>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="🔍 Search by name or USN..."
            className="flex-1 min-w-48 bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2 text-[var(--color-text-primary)] text-sm placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {["Attendance", "Marks"].map((v) => (
            <button key={v} onClick={() => { setView(v); setMsg(null); }}
              className={`px-4 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-all
                ${view === v
                  ? "bg-[var(--color-accent-solid)] text-white"
                  : "bg-[var(--color-bg-surface-alt)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"}`}>
              {v === "Attendance" ? "📅 Attendance (editable)" : "🏆 Marks (view only)"}
            </button>
          ))}
          {view === "Attendance" && (
            <>
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv,.pdf" onChange={handleUpload} className="hidden" />
              <button
                onClick={() => fileRef.current?.click()}
                disabled={loading || parsing || subjects.length === 0}
                className="px-4 py-1.5 rounded-xl text-xs font-medium cursor-pointer bg-green-600 hover:bg-green-500 disabled:opacity-40 text-white">
                {parsing ? "⏳ Reading file…" : "📤 Upload PDF / Excel"}
              </button>
              <button
                onClick={downloadTemplate}
                disabled={loading || subjects.length === 0 || students.length === 0}
                className="px-4 py-1.5 rounded-xl text-xs font-medium cursor-pointer bg-[var(--color-bg-surface-alt)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] disabled:opacity-40">
                ⬇️ Excel Template
              </button>
            </>
          )}

          {view === "Attendance" ? (
            <select value={attSubjectFilter} onChange={(e) => setAttSubjectFilter(e.target.value)} className={selectCls + " ml-auto"}>
              <option value="all">All subjects</option>
              {subjects.map((s) => <option key={s.id} value={String(s.id)}>{s.subject_name}</option>)}
            </select>
          ) : (
            <select value={markSubjectId} onChange={(e) => setMarkSubjectId(e.target.value)} className={selectCls + " ml-auto"}>
              {subjects.length === 0 && <option value="">No subjects</option>}
              {subjects.map((s) => <option key={s.id} value={String(s.id)}>{s.subject_name}</option>)}
            </select>
          )}
        </div>

        <p className="text-[var(--color-text-muted)] text-xs">
          {year} · {sem} — {filteredStudents.length} of {students.length} students · {subjects.length} subject(s)
        </p>
      </div>

      {msg && (
        <div className={`rounded-xl px-4 py-3 text-sm border
          ${msg.type === "ok" ? "bg-green-500/10 border-green-500/30 text-green-400" : "bg-red-500/10 border-red-500/30 text-red-400"}`}>
          <p>{msg.text}</p>

          {msg.skippedCols?.length > 0 && (
            <p className="text-xs mt-2 opacity-80">Columns not imported: {msg.skippedCols.join(" · ")}</p>
          )}

          {msg.notLoaded?.length > 0 && (
            <div className="mt-3 pt-3 border-t border-current/20">
              <p className="text-xs font-semibold mb-2">
                {msg.notLoaded.length} entr{msg.notLoaded.length === 1 ? "y was" : "ies were"} not loaded:
              </p>
              <div className="max-h-64 overflow-y-auto space-y-3 pr-1">
                {Object.entries(
                  msg.notLoaded.reduce((acc, n) => { (acc[n.subject] = acc[n.subject] || []).push(n); return acc; }, {})
                ).map(([subject, list]) => (
                  <div key={subject}>
                    <p className="text-xs font-semibold">{subject} — {list.length} not loaded</p>
                    <ul className="text-xs list-disc list-inside space-y-0.5 mt-1">
                      {list.map((n, i) => (
                        <li key={i}><span className="font-medium">{n.who}</span> — <span className="opacity-80">{n.reason}</span></li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {loading && <p className="text-[var(--color-text-muted)] text-sm py-6 text-center">Loading…</p>}

      {!loading && students.length === 0 && (
        <div className="text-center py-10 text-[var(--color-text-muted)]">
          <p className="text-4xl mb-2">🔍</p>
          <p className="text-sm">No students found in {year} · {sem}.</p>
        </div>
      )}

      {!loading && students.length > 0 && subjects.length === 0 && (
        <div className="text-center py-10 text-[var(--color-text-muted)]">
          <p className="text-sm">No subjects have been added for {sem} yet.</p>
        </div>
      )}

      {/* ── ATTENDANCE (editable) ── */}
      {!loading && view === "Attendance" && students.length > 0 && subjects.length > 0 && (
        <>
          <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg-surface-alt)]">
                    <th className="text-left text-[var(--color-text-secondary)] text-xs font-medium py-3 px-3 sticky left-0 bg-[var(--color-bg-surface-alt)] min-w-44 z-[1]">Student</th>
                    {visibleSubjects.map((s) => (
                      <th key={s.id} className="text-center text-[var(--color-text-secondary)] text-xs font-medium py-3 px-3 min-w-36">
                        {s.subject_name}
                        <span className="block text-[var(--color-accent-solid)] font-semibold mt-0.5">
                          {s.subject_code || "—"}
                        </span>
                        <span className="block text-[var(--color-text-muted)] font-normal">attended / total</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredStudents.map((st) => (
                    <tr key={st.id} className="border-b border-[var(--color-border)]/50">
                      <td className="py-2 px-3 sticky left-0 bg-[var(--color-bg-surface)] z-[1]">
                        <p className="text-[var(--color-text-primary)] text-xs font-semibold truncate max-w-40">{st.name}</p>
                        <p className="text-[var(--color-text-muted)] text-xs">{st.usn || st.id}</p>
                      </td>
                      {visibleSubjects.map((sub) => {
                        const key = `${st.id}|${sub.id}`;
                        const cell = cellOf(key);
                        const changed = !!edits[key];
                        const p = pctOf(cell.a, cell.t);
                        return (
                          <td key={sub.id} className="py-2 px-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <input
                                inputMode="numeric"
                                value={cell.a}
                                onChange={(e) => setCell(key, "a", e.target.value)}
                                placeholder="0"
                                className={`w-12 text-center bg-[var(--color-bg-surface-alt)] border rounded-lg py-1 text-xs text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-accent-solid)]
                                  ${changed ? "border-amber-500" : "border-[var(--color-border)]"}`}
                              />
                              <span className="text-[var(--color-text-muted)] text-xs">/</span>
                              <input
                                inputMode="numeric"
                                value={cell.t}
                                onChange={(e) => setCell(key, "t", e.target.value)}
                                placeholder="0"
                                className={`w-12 text-center bg-[var(--color-bg-surface-alt)] border rounded-lg py-1 text-xs text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-accent-solid)]
                                  ${changed ? "border-amber-500" : "border-[var(--color-border)]"}`}
                              />
                            </div>
                            <p className={`text-xs mt-1 font-medium ${pctClass(p)}`}>{p === null ? (cell.a === "" ? "Not received" : "\u2014") : `${p}%`}</p>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {filteredStudents.length === 0 && (
                    <tr><td colSpan={visibleSubjects.length + 1} className="text-center py-8 text-[var(--color-text-muted)] text-sm">No students match your search.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-[var(--color-text-muted)] text-xs">
              {dirtyCount > 0 ? `${dirtyCount} unsaved change${dirtyCount === 1 ? "" : "s"} (highlighted in amber)` : "No changes yet. Edit any cell to update attendance."}
            </p>
            <div className="flex gap-2">
              {dirtyCount > 0 && (
                <button onClick={() => { setEdits({}); setMsg(null); }}
                  className="px-4 py-2 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-primary)] rounded-xl text-sm cursor-pointer">
                  Discard
                </button>
              )}
              <button onClick={prepareSave} disabled={dirtyCount === 0}
                className="px-4 py-2 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-40 text-white rounded-xl text-sm font-semibold cursor-pointer">
                💾 Save Attendance{dirtyCount > 0 ? ` (${dirtyCount})` : ""}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── MARKS (read-only) ── */}
      {!loading && view === "Marks" && students.length > 0 && subjects.length > 0 && (
        <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between gap-2 flex-wrap">
            <p className="text-[var(--color-text-primary)] text-sm font-semibold">{markSubject?.subject_name || "—"}</p>
            <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--color-bg-surface-alt)] text-[var(--color-text-muted)]">🔒 Marks are entered by faculty — view only</span>
          </div>
          {markAssessments.length === 0 ? (
            <p className="text-[var(--color-text-muted)] text-sm text-center py-8">Faculty hasn't set up any internals for this subject yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg-surface-alt)]">
                    <th className="text-left text-[var(--color-text-secondary)] text-xs font-medium py-3 px-3 sticky left-0 bg-[var(--color-bg-surface-alt)] min-w-44 z-[1]">Student</th>
                    {markAssessments.map((a) => (
                      <th key={a.id} className="text-center text-[var(--color-text-secondary)] text-xs font-medium py-3 px-3 whitespace-nowrap">
                        Internal {a.assessment_number}
                        <span className="block text-[var(--color-text-muted)] font-normal">
                          max {a.max_marks}{a.is_published ? "" : " · unpublished"}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredStudents.map((st) => (
                    <tr key={st.id} className="border-b border-[var(--color-border)]/50">
                      <td className="py-2 px-3 sticky left-0 bg-[var(--color-bg-surface)] z-[1]">
                        <p className="text-[var(--color-text-primary)] text-xs font-semibold truncate max-w-40">{st.name}</p>
                        <p className="text-[var(--color-text-muted)] text-xs">{st.usn || st.id}</p>
                      </td>
                      {markAssessments.map((a) => {
                        const row = markMap[`${st.id}|${a.id}`];
                        return (
                          <td key={a.id} className="py-2 px-3 text-center text-xs text-[var(--color-text-primary)]">
                            {row ? `${row.marks_obtained}/${a.max_marks}` : <span className="text-[var(--color-text-muted)]">—</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {filteredStudents.length === 0 && (
                    <tr><td colSpan={markAssessments.length + 1} className="text-center py-8 text-[var(--color-text-muted)] text-sm">No students match your search.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Review uploaded file — map columns/sheets to subjects */}
      {importPlan && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-6 max-w-2xl w-full shadow-2xl max-h-[90vh] overflow-y-auto">
            <h3 className="text-[var(--color-text-primary)] font-bold text-lg mb-1">Review Uploaded Attendance</h3>
            <p className="text-[var(--color-text-muted)] text-xs mb-4">
              {importPlan.kind === "pdf" ? "📄" : "📊"} {importPlan.fileName}
              {importPlan.sem != null && <> · SEM {importPlan.sem}</>}
              {importPlan.period && <> · {importPlan.period}</>}
              {importPlan.studentCount != null && <> · {importPlan.studentCount} students in file</>}
            </p>

            {importWarnings.semMismatch && (
              <div className="rounded-xl px-4 py-3 text-xs border bg-amber-500/10 border-amber-500/30 text-amber-400 mb-3">
                ⚠ This file is for Semester {importPlan.sem}, but you are on {year} · {sem}. Cancel and switch the semester if that is not intended.
              </div>
            )}
            {importWarnings.duplicates && (
              <div className="rounded-xl px-4 py-3 text-xs border bg-red-500/10 border-red-500/30 text-red-400 mb-3">
                Two columns are mapped to the same subject. Pick a different subject for one of them, or skip it.
              </div>
            )}

            <p className="text-[var(--color-text-secondary)] text-xs mb-2">
              Match each column / sheet in the file to a subject. Your choice is remembered for next time.
            </p>

            <div className="space-y-2 mb-5">
              {importPlan.sources.map((src, si) => {
                const empty = src.rows.length === 0;
                return (
                  <div key={si} className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl p-3 flex flex-wrap items-center gap-3">
                    <div className="min-w-24">
                      <p className="text-[var(--color-text-primary)] text-sm font-semibold">{src.label}</p>
                      <p className="text-[var(--color-text-muted)] text-xs">
                        {empty ? "no attendance data" : `${src.rows.length} students`}
                        {src.total != null && ` · ${src.total} classes`}
                      </p>
                    </div>
                    {empty ? (
                      <p className="text-amber-400 text-xs flex-1">{src.note || "Nothing to import"} — skipped.</p>
                    ) : (
                      <select
                        value={importPlan.mapping[si] !== undefined ? String(importPlan.mapping[si]) : ""}
                        onChange={(e) => setSourceSubject(si, e.target.value)}
                        className={selectCls + " flex-1 min-w-48"}>
                        <option value="">— Skip this column —</option>
                        {subjects.map((s) => (
                          <option key={s.id} value={String(s.id)}>
                            {s.subject_name}{s.subject_code ? ` (${s.subject_code})` : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })}
            </div>

            {importReview.some((r) => r.missing.length > 0) && (
              <div className="rounded-xl px-4 py-3 text-xs border bg-amber-500/10 border-amber-500/30 text-amber-400 mb-5 space-y-2 max-h-40 overflow-y-auto">
                <p className="font-semibold">Registered students with no attendance in this file:</p>
                {importReview.filter((r) => r.missing.length > 0).map((r) => (
                  <p key={r.label}>
                    <span className="font-medium">{r.subjectName}</span> ({r.missing.length}):{" "}
                    {r.missing.slice(0, 12).map((st) => `${st.name} (${st.usn || st.id})`).join(", ")}
                    {r.missing.length > 12 ? `, +${r.missing.length - 12} more` : ""}
                  </p>
                ))}
                <p className="text-[var(--color-text-muted)]">Their current attendance stays unchanged.</p>
              </div>
            )}

            <div className="flex gap-3">
              <button onClick={() => setImportPlan(null)}
                className="flex-1 py-2.5 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-primary)] rounded-xl text-sm cursor-pointer">
                Cancel
              </button>
              <button onClick={applyImport}
                disabled={importWarnings.mappedCount === 0 || importWarnings.duplicates}
                className="flex-1 py-2.5 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-40 text-white rounded-xl text-sm font-semibold cursor-pointer">
                Load into table{importWarnings.mappedCount > 0 ? ` (${importWarnings.mappedCount})` : ""}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm attendance save */}
      {confirmRows && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-[var(--color-text-primary)] font-bold text-lg mb-2">Confirm Attendance Changes</h3>
            <p className="text-[var(--color-text-secondary)] text-sm mb-2">
              Save <span className="text-[var(--color-text-primary)] font-medium">{confirmRows.length}</span> attendance entr{confirmRows.length === 1 ? "y" : "ies"} for{" "}
              <span className="text-[var(--color-text-primary)] font-medium">{year} · {sem}</span>?
            </p>
            <p className="text-[var(--color-text-muted)] text-xs mb-6">
              This overwrites the attendance previously entered by faculty for these students and subjects.
            </p>
            <div className="flex gap-3">
              <button onClick={() => setConfirmRows(null)} disabled={saving}
                className="flex-1 py-2.5 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-primary)] rounded-xl text-sm cursor-pointer disabled:opacity-50">
                Cancel
              </button>
              <button onClick={executeSave} disabled={saving}
                className="flex-1 py-2.5 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-50 text-white rounded-xl text-sm font-semibold cursor-pointer">
                {saving ? "Saving..." : "Confirm Save"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminDashboard() {
  const { user, updateStudentStatus, promoteStudent, detainStudent, removeStudent, getLoginLog, enrolledVersion, manageUserRoles, updateUserProfile } = useAuth();
  const {
    complaints, updateComplaintStatus, removeComplaint,
    announcements, addAnnouncement, removeAnnouncement,
    notices, addNotice, removeNotice,
    gallery, addGalleryPhoto, removeGalleryPhoto,
    addPromotion,
  } = useLMS();

  const location = useLocation();

  // Re-fetch whenever a student registers, logs in or edits their details
  // (Supabase realtime, plus a 60-second safety net and refresh on tab focus).
  const liveTick = useLiveRefresh(["profiles", "login_logs", "user_roles", "event_registrations"]);

  const [mobileOpen, setMobileOpen] = useState(false);
  const [activeTab, setActiveTab]   = useState(
    TABS.includes(location.state?.tab) ? location.state.tab : "Overview"
  );

  // Sidebar items navigate here with { state: { tab } } — switch tabs even
  // when we're already on /admin (location.key changes on every navigation).
  useEffect(() => {
    const t = location.state?.tab;
    setActiveTab(TABS.includes(t) ? t : "Overview");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  const [annTitle, setAnnTitle]     = useState("");
  const [annTag, setAnnTag]         = useState("Notice");
  // Announcement targeting — either specific semester(s), or the whole branch.
  const [annSemesters, setAnnSemesters] = useState([]);
  const [annBranchWide, setAnnBranchWide] = useState(false);
  // Announcement attachment (image / PDF / document) — optional.
  const [annFile, setAnnFile]       = useState(null);
  const [annPosting, setAnnPosting] = useState(false);
  const annFileRef = useRef(null);
  const [searchStudent, setSearchStudent] = useState("");
  const [filterYear, setFilterYear]       = useState("All");
  const [filterSem, setFilterSem]         = useState("All");
  const [filterStatus, setFilterStatus]   = useState("All");
  const [filterEntry, setFilterEntry]     = useState("All");
  const [confirmAction, setConfirmAction] = useState(null);
  const [userRolesMap, setUserRolesMap] = useState({});
  const [pendingRoles, setPendingRoles] = useState({});
  const [roleSearch, setRoleSearch] = useState("");
  const [savingRoles, setSavingRoles] = useState(null);

  // Change Semester — admin corrects a student who registered with the
  // wrong year/semester. Sets any semester directly (forward or backward),
  // unlike Promote which only moves one step forward.
  const [changeSemStudent, setChangeSemStudent] = useState(null);
  const [changeSemIdx, setChangeSemIdx]         = useState("");
  const [changeSemSaving, setChangeSemSaving]   = useState(false);

  const openChangeSem = (s) => {
    const idx = SEM_SEQUENCE.findIndex((x) => x.year === s.year && x.sem === s.sem);
    setChangeSemIdx(idx >= 0 ? String(idx) : "");
    setChangeSemStudent(s);
  };

  const executeChangeSem = async () => {
    if (!changeSemStudent || changeSemIdx === "") return;
    const target = SEM_SEQUENCE[Number(changeSemIdx)];
    setChangeSemSaving(true);
    const result = await updateUserProfile(changeSemStudent.id, { year: target.year, sem: target.sem });
    setChangeSemSaving(false);
    if (result.success) {
      setChangeSemStudent(null);
    } else {
      alert("Failed to change semester: " + result.error);
    }
  };

  // Sorting — Student Management
  const [sortBy, setSortBy]   = useState("name");
  const [sortDir, setSortDir] = useState("asc");

  const toggleSort = (key) => {
    if (sortBy === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortBy(key); setSortDir("asc"); }
  };

  // Bulk Promote — promote every active student in a chosen Year/Sem
  // to the next semester in SEM_SEQUENCE, in one action.
  const [bulkPromoteYear, setBulkPromoteYear] = useState(SEM_SEQUENCE[0].year);
  const [bulkPromoteSem, setBulkPromoteSem]   = useState(SEM_SEQUENCE[0].sem);
  const [confirmBulkPromote, setConfirmBulkPromote] = useState(null);
  const [bulkPromoting, setBulkPromoting]     = useState(false);
  const [bulkPromoteMsg, setBulkPromoteMsg]   = useState("");

  const openBulkPromoteConfirm = () => {
    const idx = SEM_SEQUENCE.findIndex((s) => s.year === bulkPromoteYear && s.sem === bulkPromoteSem);
    if (idx === -1 || idx === SEM_SEQUENCE.length - 1) {
      alert("There is no next semester to promote into.");
      return;
    }
    const next = SEM_SEQUENCE[idx + 1];
    const eligible = students.filter(
      (s) => s.year === bulkPromoteYear && s.sem === bulkPromoteSem && (s.status || "active") === "active"
    );
    if (eligible.length === 0) {
      alert(`No active students found in ${bulkPromoteYear} · ${bulkPromoteSem}.`);
      return;
    }
    setConfirmBulkPromote({
      students: eligible,
      fromYear: bulkPromoteYear, fromSem: bulkPromoteSem,
      toYear: next.year, toSem: next.sem,
    });
  };

  const executeBulkPromote = async () => {
    if (!confirmBulkPromote) return;
    setBulkPromoting(true);
    const { students: list, fromYear, fromSem, toYear, toSem } = confirmBulkPromote;
    for (const s of list) {
      promoteStudent(s.id);
      logStatusEvent({ studentId: s.id, event: "promoted", year: fromYear, sem: fromSem, remarks: `to ${toSem}`, by: user?.name });
      await addPromotion({ studentId: s.id, studentName: s.name, fromYear, fromSem, toYear, toSem });
    }
    setBulkPromoting(false);
    setBulkPromoteMsg(`✅ Promoted ${list.length} student(s) from ${fromSem} to ${toSem}.`);
    setConfirmBulkPromote(null);
    setTimeout(() => setBulkPromoteMsg(""), 4000);
  };

  // Notice board
  const [noticeTitle, setNoticeTitle]     = useState("");
  const [noticeContent, setNoticeContent] = useState("");
  const [noticeTag, setNoticeTag]         = useState("Notice");
  const [noticeCustomTag, setNoticeCustomTag] = useState("");
  const [noticeFile, setNoticeFile]       = useState(null);
  const [noticePosting, setNoticePosting] = useState(false);
  const noticeFileRef = useRef(null);
  // Notice targeting — either specific semester(s), or the whole branch.
  const [noticeSemesters, setNoticeSemesters] = useState([]);
  const [noticeBranchWide, setNoticeBranchWide] = useState(false);

  // Gallery
  const [galleryCaption, setGalleryCaption] = useState("");
  const [galleryFile, setGalleryFile]       = useState(null);
  const [galleryUploading, setGalleryUploading] = useState(false);

  const [students, setStudents]   = useState([]);
  const [faculty, setFaculty]     = useState([]);
  const [placement, setPlacement] = useState([]);
  const [admins, setAdmins]       = useState([]);
  const [loginLog, setLoginLog]   = useState([]);

  // Event registrations grouped by semester (Admin analytics)
  const [eventRegSummary, setEventRegSummary] = useState([]);

  // Events tab — full raw registration list + filters
  const [eventRegistrations, setEventRegistrations] = useState([]);
  const [eventSearch, setEventSearch]               = useState("");
  const [eventFilterCategory, setEventFilterCategory] = useState("All");
  const [eventFilterYear, setEventFilterYear]         = useState("All");
  const [eventFilterSem, setEventFilterSem]           = useState("All");

  // Events tab — remove a single registration
  const [confirmRemoveReg, setConfirmRemoveReg] = useState(null);

  const handleRemoveRegistration = async () => {
    if (!confirmRemoveReg) return;
    const result = await deleteEventRegistration(confirmRemoveReg.id);
    if (result.ok) {
      setEventRegistrations((prev) => prev.filter((r) => r.id !== confirmRemoveReg.id));
    } else {
      alert("Failed to remove registration: " + result.error);
    }
    setConfirmRemoveReg(null);
  };

  useEffect(() => {
    getAllStudents().then(setStudents);
    getAllFaculty().then(setFaculty);
    getAllPlacement().then(setPlacement);
    getAllAdmins().then(setAdmins);
    getLoginLog().then(setLoginLog);
    getAllUserRoles().then((rows) => {
      const map = {};
      rows.forEach((r) => {
        if (!map[r.user_id]) map[r.user_id] = [];
        map[r.user_id].push(r.role);
      });
      setUserRolesMap(map);
    });
    getEventRegistrationSummary().then(setEventRegSummary);
    getAllEventRegistrations().then(setEventRegistrations);
  }, [enrolledVersion, liveTick]);

  const filteredStudents = students.filter((s) => {
    const matchSearch = searchStudent === "" ||
      s.name.toLowerCase().includes(searchStudent.toLowerCase()) ||
      (s.usn || s.id).toLowerCase().includes(searchStudent.toLowerCase());
    const matchYear   = filterYear   === "All" || s.year   === filterYear;
    const matchSem    = filterSem    === "All" || s.sem    === filterSem;
    const matchStatus = filterStatus === "All" || (s.status || "active") === filterStatus;
    const matchEntry  = filterEntry  === "All" ||
      (filterEntry === "lateral" ? isLateralStudent(s) : !isLateralStudent(s));
    return matchSearch && matchYear && matchSem && matchStatus && matchEntry;
  });

  const sortedStudents = [...filteredStudents].sort((a, b) => {
    let av, bv;
    switch (sortBy) {
      case "usn":    av = (a.usn || a.id) || ""; bv = (b.usn || b.id) || ""; break;
      case "sem":    av = a.sem || ""; bv = b.sem || ""; break;
      case "status": av = a.status || "active"; bv = b.status || "active"; break;
      default:       av = a.name || ""; bv = b.name || "";
    }
    const cmp = String(av).trim().toLowerCase().localeCompare(
      String(bv).trim().toLowerCase(), undefined, { numeric: true }
    );
    return sortDir === "asc" ? cmp : -cmp;
  });

  const activeStudents   = students.filter((s) => (s.status || "active") === "active").length;
  const dropoutStudents  = students.filter((s) => s.status === "dropout").length;
  const detainedStudents = students.filter((s) => s.status === "detained").length;
  const openComplaints   = complaints.filter((c) => c.status === "Pending").length;

  // Lateral entry students (overview counts + Student Management shortcut)
  const lateralStudents   = students.filter(isLateralStudent);
  const lateralUsnPending = lateralStudents.filter((s) => !s.usn).length;

  // Jump to Student Management filtered to lateral students (optionally one semester)
  const openLateralStudents = (year = "All", sem = "All") => {
    setSearchStudent("");
    setFilterEntry("lateral");
    setFilterStatus("All");
    setFilterYear(year);
    setFilterSem(sem);
    setActiveTab("Student Management");
  };

  // Events tab — derived filter options + filtered rows
  const eventCategories = Array.from(
    new Set(eventRegistrations.map((r) => r.event_category).filter(Boolean))
  );

  const filteredEventRegs = eventRegistrations.filter((r) => {
    const q = eventSearch.trim().toLowerCase();
    const matchSearch = !q ||
      r.student_name?.toLowerCase().includes(q) ||
      r.usn?.toLowerCase().includes(q) ||
      r.event_title?.toLowerCase().includes(q);
    const matchCategory = eventFilterCategory === "All" || r.event_category === eventFilterCategory;
    const matchYear      = eventFilterYear === "All" || SEM_TO_YEAR_MAP[r.semester] === eventFilterYear;
    const matchSem        = eventFilterSem === "All" || r.semester === eventFilterSem;
    return matchSearch && matchCategory && matchYear && matchSem;
  });

  const handleAction = (studentId, action) => {
    const labels = {
      promote: "Promote to next semester",
      detain: "Mark as Detained (repeat semester)",
      dropout: "Mark as Dropout (disable login)",
      active: "Restore to Active",
      transfer: "Mark as Transferred",
      remove: "Permanently Remove",
    };
    setConfirmAction({ studentId, action, label: labels[action] });
  };

  const executeAction = () => {
    if (!confirmAction) return;
    const { studentId, action } = confirmAction;

    // Record this change in the student's year-by-year history.
    const histEvent = { promote: "promoted", detain: "detained", dropout: "dropout", active: "restored", transfer: "transferred" }[action];
    if (histEvent) {
      const stu = students.find((s) => s.id === studentId);
      logStatusEvent({ studentId, event: histEvent, year: stu?.year, sem: stu?.sem, by: user?.name });
    }

    switch (action) {
      case "promote": {
        // Capture current position BEFORE promoting so we know what to notify
        const student = students.find((s) => s.id === studentId);
        const currentIdx = SEM_SEQUENCE.findIndex(
          (s) => s.sem === student?.sem && s.year === student?.year
        );
        const next = currentIdx !== -1 && currentIdx < SEM_SEQUENCE.length - 1
          ? SEM_SEQUENCE[currentIdx + 1]
          : null;

        promoteStudent(studentId);

        // Marks/attendance are keyed by studentId + subject, so they are
        // never touched by this — only year/sem change, records stay intact.
        if (student && next) {
          addPromotion({
            studentId,
            studentName: student.name,
            fromYear: student.year,
            fromSem: student.sem,
            toYear: next.year,
            toSem: next.sem,
          });
        }
        break;
      }
      case "detain": detainStudent(studentId); break;
      case "dropout": updateStudentStatus(studentId, "dropout"); break;
      case "active": updateStudentStatus(studentId, "active"); break;
      case "transfer": updateStudentStatus(studentId, "transferred"); break;
      case "remove": removeStudent(studentId); break;
    }
    setConfirmAction(null);
  };

  // Notice targeting — checking "Whole Branch" clears any selected
  // semesters (mutually exclusive); picking a semester turns branch-wide off.
  const toggleNoticeSemester = (sem) => {
    setNoticeBranchWide(false);
    setNoticeSemesters((prev) =>
      prev.includes(sem) ? prev.filter((s) => s !== sem) : [...prev, sem]
    );
  };

  const toggleNoticeBranchWide = () => {
    setNoticeBranchWide((prev) => {
      const next = !prev;
      if (next) setNoticeSemesters([]);
      return next;
    });
  };

  // Announcement targeting — same mutually-exclusive pattern as Notice Board.
  const toggleAnnSemester = (sem) => {
    setAnnBranchWide(false);
    setAnnSemesters((prev) =>
      prev.includes(sem) ? prev.filter((s) => s !== sem) : [...prev, sem]
    );
  };

  const toggleAnnBranchWide = () => {
    setAnnBranchWide((prev) => {
      const next = !prev;
      if (next) setAnnSemesters([]);
      return next;
    });
  };

  // Notice can be posted as a plain message, or with an optional
  // attachment (PDF, image, etc.) — addNotice uploads it to Cloudinary,
  // same as on the Faculty dashboard. Target can be one or more specific
  // semesters, or the whole branch.
  // If "Other" is selected as the type, the custom text the admin typed
  // is used as the tag instead (falls back to "Notice" if left blank).
  const handlePostNotice = async () => {
    if (!noticeTitle.trim()) return;
    const finalTag = noticeTag === "Other" ? (noticeCustomTag.trim() || "Notice") : noticeTag;
    setNoticePosting(true);
    try {
      await addNotice(
        {
          title: noticeTitle,
          content: noticeContent,
          tag: finalTag,
          postedBy: user?.name,
          postedRole: "admin",
          semesters: noticeBranchWide ? [] : noticeSemesters,
          isBranchWide: noticeBranchWide,
        },
        noticeFile
      );
      setNoticeTitle("");
      setNoticeContent("");
      setNoticeTag("Notice");
      setNoticeCustomTag("");
      setNoticeFile(null);
      setNoticeSemesters([]);
      setNoticeBranchWide(false);
      if (noticeFileRef.current) noticeFileRef.current.value = "";
    } catch (err) {
      alert("Failed to post notice: " + err.message);
    }
    setNoticePosting(false);
  };

  // Announcement can be posted as plain text, or with an optional attachment
  // (image, PDF or document). The file is passed as the 2nd argument to
  // addAnnouncement, which must upload it (same as addNotice) and store
  // fileUrl / fileName on the announcement.
  const handlePostAnnouncement = async () => {
    if (!annTitle.trim() || annPosting) return;
    setAnnPosting(true);
    try {
      await addAnnouncement(
        {
          title: annTitle,
          tag: annTag,
          postedBy: user?.name,
          semesters: annBranchWide ? [] : annSemesters,
          isBranchWide: annBranchWide,
        },
        annFile
      );
      setAnnTitle("");
      setAnnSemesters([]);
      setAnnBranchWide(false);
      setAnnFile(null);
      if (annFileRef.current) annFileRef.current.value = "";
    } catch (err) {
      alert("Failed to post announcement: " + err.message);
    }
    setAnnPosting(false);
  };

  const handleUploadGalleryPhoto = async () => {
    if (!galleryCaption.trim() || !galleryFile) {
      alert("Please add a caption and select a photo.");
      return;
    }
    setGalleryUploading(true);
    try {
      await addGalleryPhoto({ caption: galleryCaption, uploadedBy: user?.name, category: "Admin" }, galleryFile);
      setGalleryCaption("");
      setGalleryFile(null);
    } catch (err) {
      // Photo still shows locally via the fallback list in LMSContext even
      // when this rejects (e.g. Firestore rules) — just let the admin know.
      console.warn("Gallery sync warning:", err.message);
    }
    setGalleryUploading(false);
  };

  const allUsers = [...students, ...faculty, ...placement, ...admins];

  const getRolesFor = (u) => {
    if (pendingRoles[u.id]) return pendingRoles[u.id];
    return Array.from(new Set([u.role, ...(userRolesMap[u.id] || [])]));
  };

  const toggleRole = (u, role) => {
    if (role === u.role) return; // primary role can't be unchecked here
    const current = getRolesFor(u);
    const next = current.includes(role)
      ? current.filter((r) => r !== role)
      : [...current, role];
    setPendingRoles((prev) => ({ ...prev, [u.id]: next }));
  };

  const savePermissions = async (u) => {
    const roles = getRolesFor(u);
    setSavingRoles(u.id);
    const result = await manageUserRoles(u.id, roles, u.role);
    setSavingRoles(null);
    if (result.success) {
      setUserRolesMap((prev) => ({ ...prev, [u.id]: roles }));
      setPendingRoles((prev) => { const p = { ...prev }; delete p[u.id]; return p; });
    } else {
      alert("Failed to save roles: " + result.error);
    }
  };

  // ── EXPORT TO EXCEL (CSV) ─────────────────────────────────────
  const exportToExcel = () => {
    const rows = [];
    rows.push(["CSEAIML LMS — Login & Student Records", "", "", "", "", "", "", "", ""]);
    rows.push([`Generated: ${new Date().toLocaleString()}`]);
    rows.push([]);

    rows.push(["=== STUDENTS (grouped by Year & Semester) ==="]);
    rows.push(["USN/ID", "Name", "Branch", "Year", "Semester", "Email", "Phone", "Status", "Last Login"]);

    // Group students by year+sem for easy record-keeping
    SEM_SEQUENCE.forEach(({ year, sem }) => {
      const group = students.filter((s) => s.year === year && s.sem === sem);
      if (group.length === 0) return;
      rows.push([`--- ${year} / ${sem} ---`]);
      group.forEach((s) => {
        const log = loginLog.find((l) => l.user_id === s.id);
        rows.push([
          s.usn || s.id, s.name, s.branch || "CSEAIML",
          s.year, s.sem, s.email || "", s.phone || "",
          s.status || "active",
          log && log.logged_in_at ? new Date(log.logged_in_at).toLocaleString() : "Never",
        ]);
      });
    });

    rows.push([]);
    rows.push(["=== FACULTY ==="]);
    rows.push(["ID", "Name", "Branch", "Subject", "Email", "Phone", "Last Login"]);
    faculty.forEach((f) => {
      const log = loginLog.find((l) => l.user_id === f.id);
      rows.push([
        f.id, f.name, f.branch || "CSEAIML", f.subject || "",
        f.email || "", f.phone || "",
        log && log.logged_in_at ? new Date(log.logged_in_at).toLocaleString() : "Never",
      ]);
    });

    rows.push([]);
    rows.push(["=== PLACEMENT OFFICERS ==="]);
    rows.push(["ID", "Name", "Dept", "Email", "Phone", "Last Login"]);
    placement.forEach((p) => {
      const log = loginLog.find((l) => l.user_id === p.id);
      rows.push([
        p.id, p.name, p.dept || "CSEAIML",
        p.email || "", p.phone || "",
        log && log.logged_in_at ? new Date(log.logged_in_at).toLocaleString() : "Never",
      ]);
    });

    rows.push([]);
    rows.push(["=== ADMINS ==="]);
    rows.push(["ID", "Name", "Dept", "Email", "Phone", "Last Login"]);
    admins.forEach((a) => {
      const log = loginLog.find((l) => l.user_id === a.id);
      rows.push([
        a.id, a.name, a.dept || "CSEAIML",
        a.email || "", a.phone || "",
        log && log.logged_in_at ? new Date(log.logged_in_at).toLocaleString() : "Never",
      ]);
    });

    rows.push([]);
    rows.push(["=== ALL LOGIN LOG (most recent first) ==="]);
    rows.push(["User ID", "Name", "Role", "USN", "Login Time"]);
    loginLog.forEach((l) => {
      rows.push([l.user_id, l.user_name, l.role, l.usn, l.logged_in_at ? new Date(l.logged_in_at).toLocaleString() : ""]);
    });

    const csv = rows.map((r) =>
      r.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(",")
    ).join("\n");

    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = `CSEAIML_LMS_Records_${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-screen bg-[var(--color-bg-app)] overflow-hidden">
      <Sidebar mobileOpen={mobileOpen} setMobileOpen={setMobileOpen} />

      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        <Navbar onMenuClick={() => setMobileOpen(true)} title="Admin Panel" />

        <main className="flex-1 overflow-y-auto overflow-x-hidden p-4 lg:p-6 space-y-5 min-w-0">

          {/* Header */}
          <div className="bg-gradient-to-r from-[var(--color-accent-from)] to-[var(--color-accent-to)] rounded-2xl p-5 text-white">
            <p className="text-white/80 text-sm mb-1">Admin Panel 🛡️</p>
            <h2 className="text-2xl font-bold">{user?.name}</h2>
            <p className="text-white/80 text-sm mt-1">CSEAIML · Full Access</p>
          </div>

          {/* Tabs */}
          <div className="flex gap-2 flex-wrap">
            {TABS.map((tab) => (
              <button key={tab} onClick={() => setActiveTab(tab)}
                className={`px-4 py-2 rounded-xl text-sm font-medium transition-all cursor-pointer
                  ${activeTab === tab
                    ? "bg-[var(--color-accent-solid)] text-white"
                    : "bg-[var(--color-bg-surface-alt)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"}`}>
                {tab}
              </button>
            ))}
          </div>

          {/* ── OVERVIEW ── */}
          {activeTab === "Overview" && (
            <div className="space-y-5">

              {/* Export button */}
              <div className="flex items-center justify-between flex-wrap gap-3">
                <h3 className="text-[var(--color-text-primary)] font-semibold text-lg">📊 Overview</h3>
                <button
                  onClick={exportToExcel}
                  className="px-4 py-2 bg-green-600 hover:bg-green-500 text-white rounded-xl text-sm font-medium cursor-pointer flex items-center gap-2 transition-all">
                  📥 Export Records to Excel
                </button>
              </div>
              <NewUsersPanel
  users={allUsers}
  loginLog={loginLog}
  adminId={user?.id}
  onOpenStudent={(s) => {
    setSearchStudent(s.name || "");
    setFilterStatus("All");
    setFilterEntry("All");
    setFilterYear("All");
    setFilterSem("All");
    setActiveTab("Student Management");
  }}
/>

              {/* Stats */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { label: "Active Students",    value: activeStudents,       icon: "🎓", color: "from-blue-500 to-cyan-500" },
                  { label: "Faculty Members",    value: faculty.length,       icon: "👨‍🏫", color: "from-violet-500 to-purple-500" },
                  { label: "Open Complaints",    value: openComplaints,       icon: "📬", color: "from-rose-500 to-pink-500" },
                  { label: "Announcements",      value: announcements.length, icon: "📢", color: "from-amber-500 to-orange-500" },
                  { label: "Detained",           value: detainedStudents,     icon: "⚠️", color: "from-amber-500 to-yellow-500" },
                  { label: "Dropouts",           value: dropoutStudents,      icon: "🚫", color: "from-red-500 to-rose-500" },
                  { label: "Placement Officers", value: placement.length,     icon: "💼", color: "from-emerald-500 to-teal-500" },
                  { label: "Total Students",     value: students.length,      icon: "👥", color: "from-indigo-500 to-blue-500" },
                ].map((s) => (
                  <div key={s.label} className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4">
                    <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${s.color} flex items-center justify-center text-lg mb-3`}>
                      {s.icon}
                    </div>
                    <p className="text-2xl font-bold text-[var(--color-text-primary)]">{s.value}</p>
                    <p className="text-[var(--color-text-secondary)] text-xs mt-0.5">{s.label}</p>
                  </div>
                ))}
              </div>

              {/* Students per sem */}
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <h3 className="text-[var(--color-text-primary)] font-semibold mb-4">📊 Active Students per Semester</h3>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {SEM_SEQUENCE.map(({ year, sem }) => {
                    const count = students.filter((s) => s.sem === sem && s.year === year && (s.status || "active") === "active").length;
                    return (
                      <div key={sem} className="bg-[var(--color-bg-surface-alt)] rounded-xl p-3 flex items-center justify-between">
                        <div>
                          <p className="text-[var(--color-text-secondary)] text-xs font-medium">{sem}</p>
                          <p className="text-[var(--color-text-muted)] text-xs">{year}</p>
                        </div>
                        <span className="text-[var(--color-text-primary)] font-bold text-lg">{count}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Lateral entry students per sem */}
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
                  <h3 className="text-[var(--color-text-primary)] font-semibold">🎓 Lateral Entry Students per Semester</h3>
                  <button onClick={() => openLateralStudents()}
                    className="px-3 py-1.5 bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                    View all lateral students →
                  </button>
                </div>
                <p className="text-[var(--color-text-muted)] text-xs mb-4">
                  Total: <span className="text-[var(--color-text-primary)] font-medium">{lateralStudents.length}</span>
                  {" · "}USN pending: <span className="text-amber-400 font-medium">{lateralUsnPending}</span>
                  {" · "}Logged in: <span className="text-green-400 font-medium">{lateralStudents.filter((s) => lastLoginOf(s, loginLog)).length}</span>
                  {" · "}Tap a semester to see those students.
                </p>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {SEM_SEQUENCE.map(({ year, sem }) => {
                    const count = lateralStudents.filter((s) => s.sem === sem && s.year === year).length;
                    return (
                      <button key={sem} onClick={() => openLateralStudents(year, sem)}
                        className="bg-[var(--color-bg-surface-alt)] hover:opacity-80 rounded-xl p-3 flex items-center justify-between text-left cursor-pointer transition-all">
                        <div>
                          <p className="text-[var(--color-text-secondary)] text-xs font-medium">{sem}</p>
                          <p className="text-[var(--color-text-muted)] text-xs">{year}</p>
                        </div>
                        <span className="text-[var(--color-text-primary)] font-bold text-lg">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Event joins by semester */}
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <h3 className="text-[var(--color-text-primary)] font-semibold mb-4">🎉 Event Joins by Semester</h3>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {eventRegSummary.length === 0 && (
                    <p className="text-[var(--color-text-muted)] text-sm col-span-4">No event registrations yet.</p>
                  )}
                  {eventRegSummary.map((r) => (
                    <div key={r.semester} className="bg-[var(--color-bg-surface-alt)] rounded-xl p-3 flex items-center justify-between">
                      <p className="text-[var(--color-text-secondary)] text-xs font-medium">{r.semester}</p>
                      <span className="text-[var(--color-text-primary)] font-bold text-lg">{r.count}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Recent logins */}
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <h3 className="text-[var(--color-text-primary)] font-semibold mb-4">🔐 Recent Logins</h3>
                <div className="space-y-2">
                  {loginLog.slice(0, 8).map((l, i) => (
                    <div key={i} className="flex items-center gap-3 p-3 bg-[var(--color-bg-surface-alt)] rounded-xl">
                      <div className={`w-8 h-8 rounded-xl flex items-center justify-center text-sm flex-shrink-0
                        ${l.role === "student" ? "bg-blue-500/20" : l.role === "faculty" ? "bg-violet-500/20" : l.role === "placement" ? "bg-amber-500/20" : "bg-rose-500/20"}`}>
                        {l.role === "student" ? "🎓" : l.role === "faculty" ? "👨‍🏫" : l.role === "placement" ? "💼" : "🛡️"}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[var(--color-text-primary)] text-xs font-medium truncate">{l.user_name}</p>
                        {l.role === "student" && <p className="text-[var(--color-text-muted)] text-xs">{l.usn}</p>}
                      </div>
                      <div className="text-right flex-shrink-0">
                        <span className={`text-xs px-2 py-0.5 rounded-full capitalize
                          ${l.role === "student" ? "bg-blue-500/20 text-blue-400" :
                            l.role === "faculty" ? "bg-violet-500/20 text-violet-400" :
                            l.role === "placement" ? "bg-amber-500/20 text-amber-400" :
                            "bg-rose-500/20 text-rose-400"}`}>
                          {l.role}
                        </span>
                        <p className="text-[var(--color-text-muted)] text-xs mt-0.5">
                          {l.logged_in_at ? new Date(l.logged_in_at).toLocaleDateString() : ""}
                        </p>
                        <p className="text-[var(--color-text-muted)] text-xs">
                          {l.logged_in_at ? new Date(l.logged_in_at).toLocaleTimeString() : ""}
                        </p>
                      </div>
                    </div>
                  ))}
                  {loginLog.length === 0 && <p className="text-[var(--color-text-muted)] text-sm">No logins recorded yet.</p>}
                </div>
              </div>
            </div>
          )}

          {/* ── STUDENT MANAGEMENT ── */}
          {activeTab === "Student Management" && (
            <div className="space-y-5">

              {/* Bulk Promote Semester */}
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4 space-y-3">
                <h3 className="text-[var(--color-text-primary)] font-semibold text-sm">⬆️ Bulk Promote Semester</h3>
                <p className="text-[var(--color-text-muted)] text-xs">
                  Promotes every <span className="text-[var(--color-text-primary)]">active</span> student in the chosen semester to the next one.
                  Detained, dropout, and transferred students are skipped.
                </p>
                <div className="flex flex-wrap gap-3 items-end">
                  <div>
                    <label className="text-[var(--color-text-secondary)] text-xs block mb-1">Year</label>
                    <select value={bulkPromoteYear}
                      onChange={(e) => {
                        const y = e.target.value;
                        setBulkPromoteYear(y);
                        setBulkPromoteSem(SEM_SEQUENCE.find((s) => s.year === y)?.sem);
                      }}
                      className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm cursor-pointer">
                      {["1st Year","2nd Year","3rd Year","4th Year"].map((y) => <option key={y}>{y}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-[var(--color-text-secondary)] text-xs block mb-1">Semester</label>
                    <select value={bulkPromoteSem} onChange={(e) => setBulkPromoteSem(e.target.value)}
                      className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm cursor-pointer">
                      {SEM_SEQUENCE.filter((s) => s.year === bulkPromoteYear).map((s) => <option key={s.sem}>{s.sem}</option>)}
                    </select>
                  </div>
                  <button onClick={openBulkPromoteConfirm}
                    className="px-4 py-2 bg-green-600 hover:bg-green-500 text-white rounded-xl text-sm font-medium cursor-pointer">
                    ⬆️ Promote All in {bulkPromoteSem}
                  </button>
                </div>
                {bulkPromoteMsg && (
                  <div className="bg-green-500/10 border border-green-500/30 rounded-xl px-4 py-3 text-green-400 text-sm">{bulkPromoteMsg}</div>
                )}
              </div>

              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap gap-3 items-center">
                  <input
                    value={searchStudent}
                    onChange={(e) => setSearchStudent(e.target.value)}
                    placeholder="🔍 Search by name or USN..."
                    className="flex-1 min-w-48 bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2 text-[var(--color-text-primary)] text-sm placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)]"
                  />
                  <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    <option value="All">All Status</option>
                    <option value="active">Active</option>
                    <option value="detained">Detained</option>
                    <option value="dropout">Dropout</option>
                    <option value="transferred">Transferred</option>
                  </select>
                  <select value={filterEntry} onChange={(e) => setFilterEntry(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    <option value="All">All Entry Types</option>
                    <option value="regular">Regular</option>
                    <option value="lateral">Lateral Entry</option>
                  </select>
                  <select value={filterYear} onChange={(e) => setFilterYear(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    <option value="All">All Years</option>
                    {["1st Year","2nd Year","3rd Year","4th Year"].map((y) => <option key={y}>{y}</option>)}
                  </select>
                  <select value={filterSem} onChange={(e) => setFilterSem(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    <option value="All">All Sems</option>
                    {["Sem 1","Sem 2","Sem 3","Sem 4","Sem 5","Sem 6","Sem 7","Sem 8"].map((s) => <option key={s}>{s}</option>)}
                  </select>
                </div>

                {/* Sort controls */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-[var(--color-text-muted)] text-xs font-medium mr-1">Sort by:</span>
                  {SORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      onClick={() => toggleSort(opt.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-all flex items-center gap-1
                        ${sortBy === opt.key
                          ? "bg-[var(--color-accent-solid)] text-white"
                          : "bg-[var(--color-bg-surface-alt)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"}`}>
                      {opt.label}
                      {sortBy === opt.key && <span>{sortDir === "asc" ? "▲" : "▼"}</span>}
                    </button>
                  ))}
                </div>

                <p className="text-[var(--color-text-muted)] text-xs">Showing {sortedStudents.length} of {students.length} students</p>
              </div>

              <div className="space-y-3">
                {sortedStudents.length === 0 && (
                  <div className="text-center py-10 text-[var(--color-text-muted)]">
                    <p className="text-4xl mb-2">🔍</p>
                    <p className="text-sm">No students found.</p>
                  </div>
                )}
                {sortedStudents.map((s) => {
                  const status = s.status || "active";
                  return (
                    <div key={s.id} className={`bg-[var(--color-bg-surface)] border rounded-2xl p-4
                      ${status === "dropout" ? "border-red-500/30" :
                        status === "detained" ? "border-amber-500/30" :
                        status === "transferred" ? "border-blue-500/30" :
                        "border-[var(--color-border)]"}`}>
                      <div className="flex items-start gap-3 flex-wrap">
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-violet-500 flex items-center justify-center text-white font-bold text-sm flex-shrink-0">
                          {s.name.charAt(0)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap mb-1">
                            <p className="text-[var(--color-text-primary)] font-semibold text-sm">{s.name}</p>
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_COLORS[status] || STATUS_COLORS.active}`}>
                              {STATUS_LABELS[status] || "Active"}
                            </span>
                            {isLateralStudent(s) && (
                              <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-cyan-500/20 text-cyan-400">
                                Lateral Entry
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-secondary)]">
                            <span>🪪 {s.usn || (isLateralStudent(s) ? "USN pending" : s.id)}</span>
                            <span>📚 {s.year} · {s.sem}</span>
                            <span>🏛️ {s.branch || "CSEAIML"}</span>
                            {s.email && <span>📧 {s.email}</span>}
                            {s.phone && <span>📱 {s.phone}</span>}
                            {(() => {
                              const ll = lastLoginOf(s, loginLog);
                              return ll
                                ? <span className="text-green-400">🟢 Last login {new Date(ll).toLocaleString()}</span>
                                : <span className="text-[var(--color-text-muted)]">⚪ Never logged in</span>;
                            })()}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2 w-full sm:w-auto sm:flex-shrink-0">
                          {status !== "dropout" && status !== "transferred" && (
                            <button onClick={() => handleAction(s.id, "promote")}
                              className="px-3 py-1.5 bg-green-600/20 hover:bg-green-600/30 text-green-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                              ⬆️ Promote
                            </button>
                          )}
                          <button onClick={() => openChangeSem(s)}
                            className="px-3 py-1.5 bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                            ✏️ Change Sem
                          </button>
                          {status === "active" && (
                            <button onClick={() => handleAction(s.id, "detain")}
                              className="px-3 py-1.5 bg-amber-600/20 hover:bg-amber-600/30 text-amber-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                              🔁 Detain
                            </button>
                          )}
                          {status !== "dropout" && (
                            <button onClick={() => handleAction(s.id, "dropout")}
                              className="px-3 py-1.5 bg-red-600/20 hover:bg-red-600/30 text-red-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                              🚫 Dropout
                            </button>
                          )}
                          {status !== "active" && (
                            <button onClick={() => handleAction(s.id, "active")}
                              className="px-3 py-1.5 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                              ✅ Restore
                            </button>
                          )}
                          {status !== "transferred" && (
                            <button onClick={() => handleAction(s.id, "transfer")}
                              className="px-3 py-1.5 bg-violet-600/20 hover:bg-violet-600/30 text-violet-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                              🔀 Transfer
                            </button>
                          )}
                          <button onClick={() => handleAction(s.id, "remove")}
                            className="px-3 py-1.5 bg-[var(--color-bg-surface-alt)] hover:bg-red-900/30 text-[var(--color-text-secondary)] hover:text-red-400 rounded-lg text-xs font-medium cursor-pointer transition-all">
                            🗑️ Remove
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── STUDENT RECORDS (batch wise) ── */}
          {activeTab === "Student Records" && (
            <StudentRecords adminName={user?.name} />
          )}

          {/* ── MARKS & ATTENDANCE ── */}
          {activeTab === "Marks & Attendance" && (
            <MarksAttendancePanel adminId={user?.id} />
          )}

          {/* ── FACULTY ── */}
          {activeTab === "Faculty" && (
            <div className="space-y-4">
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <h3 className="text-[var(--color-text-primary)] font-semibold mb-4">👨‍🏫 Faculty Members ({faculty.length})</h3>
                <div className="space-y-3">
                  {faculty.map((f) => {
                    const logEntry = loginLog.find((l) => l.user_id === f.id);
                    return (
                      <div key={f.id} className="bg-[var(--color-bg-surface-alt)] rounded-xl p-4 border border-[var(--color-border)]">
                        <div className="flex items-start gap-3">
                          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-500 to-purple-500 flex items-center justify-center text-white font-bold text-sm flex-shrink-0">
                            {f.name.charAt(0)}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-[var(--color-text-primary)] font-semibold text-sm">{f.name}</p>
                            <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-secondary)] mt-1">
                              <span>📚 {f.subject || "—"}</span>
                              <span>🏛️ {f.branch || "CSEAIML"}</span>
                            </div>
                            <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-muted)] mt-1">
                              {f.email && <span>📧 {f.email}</span>}
                              {f.phone && <span>📱 {f.phone}</span>}
                            </div>
                          </div>
                          <div className="flex-shrink-0 text-right">
                            {logEntry ? (
                              <>
                                <span className="text-xs px-2 py-0.5 bg-green-500/20 text-green-400 rounded-full">🟢 Logged in</span>
                                <p className="text-[var(--color-text-muted)] text-xs mt-1">{logEntry.logged_in_at ? new Date(logEntry.logged_in_at).toLocaleString() : ""}</p>
                              </>
                            ) : (
                              <span className="text-xs px-2 py-0.5 bg-[var(--color-bg-hover)] text-[var(--color-text-muted)] rounded-full">Never logged in</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {faculty.length === 0 && <p className="text-[var(--color-text-muted)] text-sm">No faculty registered yet.</p>}
                </div>
              </div>
            </div>
          )}

          {/* ── PLACEMENT & ADMIN ── */}
          {activeTab === "Placement & Admin" && (
            <div className="space-y-4">
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <h3 className="text-[var(--color-text-primary)] font-semibold mb-4">💼 Placement Officers ({placement.length})</h3>
                <div className="space-y-3">
                  {placement.map((p) => {
                    const logEntry = loginLog.find((l) => l.user_id === p.id);
                    return (
                      <div key={p.id} className="bg-[var(--color-bg-surface-alt)] rounded-xl p-4 border border-[var(--color-border)]">
                        <div className="flex items-start gap-3">
                          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 flex items-center justify-center text-white font-bold text-sm flex-shrink-0">
                            {p.name.charAt(0)}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-[var(--color-text-primary)] font-semibold text-sm">{p.name}</p>
                            <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-secondary)] mt-1">
                              <span>🏛️ {p.dept || p.branch || "CSEAIML"}</span>
                            </div>
                            <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-muted)] mt-1">
                              {p.email && <span>📧 {p.email}</span>}
                              {p.phone && <span>📱 {p.phone}</span>}
                            </div>
                          </div>
                          <div className="flex-shrink-0 text-right">
                            {logEntry ? (
                              <>
                                <span className="text-xs px-2 py-0.5 bg-green-500/20 text-green-400 rounded-full">🟢 Logged in</span>
                                <p className="text-[var(--color-text-muted)] text-xs mt-1">{logEntry.logged_in_at ? new Date(logEntry.logged_in_at).toLocaleString() : ""}</p>
                              </>
                            ) : (
                              <span className="text-xs px-2 py-0.5 bg-[var(--color-bg-hover)] text-[var(--color-text-muted)] rounded-full">Never logged in</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {placement.length === 0 && <p className="text-[var(--color-text-muted)] text-sm">No placement officers registered.</p>}
                </div>
              </div>

              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <h3 className="text-[var(--color-text-primary)] font-semibold mb-4">🛡️ Admins ({admins.length})</h3>
                <div className="space-y-3">
                  {admins.map((a) => {
                    const logEntry = loginLog.find((l) => l.user_id === a.id);
                    return (
                      <div key={a.id} className="bg-[var(--color-bg-surface-alt)] rounded-xl p-4 border border-[var(--color-border)]">
                        <div className="flex items-start gap-3">
                          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-rose-500 to-red-500 flex items-center justify-center text-white font-bold text-sm flex-shrink-0">
                            {a.name.charAt(0)}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-[var(--color-text-primary)] font-semibold text-sm">{a.name}</p>
                            <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-secondary)] mt-1">
                              <span>🏛️ {a.dept || "CSEAIML"}</span>
                            </div>
                            <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-muted)] mt-1">
                              {a.email && <span>📧 {a.email}</span>}
                              {a.phone && <span>📱 {a.phone}</span>}
                            </div>
                          </div>
                          <div className="flex-shrink-0 text-right">
                            {logEntry ? (
                              <>
                                <span className="text-xs px-2 py-0.5 bg-green-500/20 text-green-400 rounded-full">🟢 Logged in</span>
                                <p className="text-[var(--color-text-muted)] text-xs mt-1">{logEntry.logged_in_at ? new Date(logEntry.logged_in_at).toLocaleString() : ""}</p>
                              </>
                            ) : (
                              <span className="text-xs px-2 py-0.5 bg-[var(--color-bg-hover)] text-[var(--color-text-muted)] rounded-full">Never logged in</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* ── ROLES & ACCESS ── */}
          {activeTab === "Roles & Access" && (
            <div className="space-y-4">
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4">
                <input
                  value={roleSearch}
                  onChange={(e) => setRoleSearch(e.target.value)}
                  placeholder="🔍 Search by name, email, or ID..."
                  className="w-full bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2 text-[var(--color-text-primary)] text-sm placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)]"
                />
                <p className="text-[var(--color-text-muted)] text-xs mt-2">
                  Assign extra dashboard access to specific users. Their primary role (shown locked) can't be removed here.
                </p>
              </div>

              <div className="space-y-3">
                {allUsers
                  .filter((u) => {
                    const q = roleSearch.toLowerCase();
                    return !q ||
                      u.name?.toLowerCase().includes(q) ||
                      u.email?.toLowerCase().includes(q) ||
                      (u.usn || u.id)?.toLowerCase().includes(q);
                  })
                  .map((u) => {
                    const roles = getRolesFor(u);
                    const isDirty = !!pendingRoles[u.id];
                    return (
                      <div key={u.id} className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4">
                        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
                          <div>
                            <p className="text-[var(--color-text-primary)] font-semibold text-sm">{u.name}</p>
                            <p className="text-[var(--color-text-muted)] text-xs">
                              {u.email || u.usn || u.id} · Primary role: <span className="capitalize">{u.role}</span>
                            </p>
                          </div>
                          {isDirty && (
                            <button
                              onClick={() => savePermissions(u)}
                              disabled={savingRoles === u.id}
                              className="px-3 py-1.5 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-50 text-white rounded-lg text-xs font-medium cursor-pointer"
                            >
                              {savingRoles === u.id ? "Saving..." : "💾 Save Permissions"}
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-3">
                          {ALL_ROLES.map((r) => {
                            const checked = roles.includes(r);
                            const isPrimary = r === u.role;
                            return (
                              <label
                                key={r}
                                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium
                                  ${checked ? "bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)]" : "bg-[var(--color-bg-surface-alt)] text-[var(--color-text-secondary)]"}
                                  ${isPrimary ? "opacity-70 cursor-not-allowed" : "cursor-pointer"}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={isPrimary}
                                  onChange={() => toggleRole(u, r)}
                                  className={isPrimary ? "cursor-not-allowed" : "cursor-pointer"}
                                />
                                {ROLE_LABELS_MAP[r]}{isPrimary ? " (primary)" : ""}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                {allUsers.length === 0 && (
                  <p className="text-[var(--color-text-muted)] text-sm text-center py-10">No users found.</p>
                )}
              </div>
            </div>
          )}

          {/* ── COMPLAINTS ── */}
          {activeTab === "Complaints" && (
            <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5 space-y-3">
              <h3 className="text-[var(--color-text-primary)] font-semibold">📬 All Complaints ({complaints.length})</h3>
              {complaints.length === 0 && (
                <div className="text-center py-10 text-[var(--color-text-muted)]">
                  <p className="text-4xl mb-2">📭</p>
                  <p className="text-sm">No complaints submitted yet</p>
                </div>
              )}
              {complaints.map((c) => (
                <div key={c.id} className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-2xl p-4">
                  <div className="flex items-start justify-between gap-3 flex-wrap mb-2">
                    <div className="flex gap-2 flex-wrap">
                      <span className="text-xs px-2 py-1 bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)] rounded-lg">{c.category}</span>
                      <span className={`text-xs px-2 py-1 rounded-lg font-medium
                        ${c.status === "Resolved"    ? "bg-green-500/20 text-green-400" :
                          c.status === "In Progress" ? "bg-blue-500/20 text-blue-400" :
                          "bg-amber-500/20 text-amber-400"}`}>
                        {c.status}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <select value={c.status} onChange={(e) => updateComplaintStatus(c.id, e.target.value)}
                        className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-lg px-2 py-1 text-[var(--color-text-primary)] text-xs focus:outline-none cursor-pointer">
                        <option>Pending</option>
                        <option>In Progress</option>
                        <option>Resolved</option>
                      </select>
                      <button onClick={() => removeComplaint(c.id)}
                        className="text-[var(--color-text-muted)] hover:text-red-400 cursor-pointer text-sm">🗑️</button>
                    </div>
                  </div>
                  <h4 className="text-[var(--color-text-primary)] font-semibold text-sm mb-1">{c.title}</h4>
                  <p className="text-[var(--color-text-secondary)] text-xs leading-relaxed">{c.desc}</p>
                  <p className="text-[var(--color-text-muted)] text-xs mt-2">— {c.by} · {c.date}</p>
                </div>
              ))}
            </div>
          )}

          {/* ── EVENTS ── */}
          {activeTab === "Events" && (
            <div className="space-y-5">
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap gap-3 items-center">
                  <input
                    value={eventSearch}
                    onChange={(e) => setEventSearch(e.target.value)}
                    placeholder="🔍 Search by name, USN, or event..."
                    className="flex-1 min-w-48 bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2 text-[var(--color-text-primary)] text-sm placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)]"
                  />
                  <select value={eventFilterCategory} onChange={(e) => setEventFilterCategory(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    <option value="All">All Categories</option>
                    {eventCategories.map((c) => <option key={c}>{c}</option>)}
                  </select>
                  <select value={eventFilterYear} onChange={(e) => setEventFilterYear(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    <option value="All">All Years</option>
                    {["1st Year","2nd Year","3rd Year","4th Year"].map((y) => <option key={y}>{y}</option>)}
                  </select>
                  <select value={eventFilterSem} onChange={(e) => setEventFilterSem(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    <option value="All">All Sems</option>
                    {["Sem 1","Sem 2","Sem 3","Sem 4","Sem 5","Sem 6","Sem 7","Sem 8"].map((s) => <option key={s}>{s}</option>)}
                  </select>
                </div>
                <p className="text-[var(--color-text-muted)] text-xs">Showing {filteredEventRegs.length} of {eventRegistrations.length} registrations</p>
              </div>

              <div className="space-y-3">
                {filteredEventRegs.length === 0 && (
                  <div className="text-center py-10 text-[var(--color-text-muted)]">
                    <p className="text-4xl mb-2">🎫</p>
                    <p className="text-sm">No event registrations found.</p>
                  </div>
                )}
                {filteredEventRegs.map((r) => (
                  <div key={r.id} className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-4">
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <p className="text-[var(--color-text-primary)] font-semibold text-sm">{r.student_name}</p>
                          {r.event_category && (
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)]">
                              {r.event_category}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-3 text-xs text-[var(--color-text-secondary)]">
                          <span>🪪 {r.usn}</span>
                          <span>📚 {SEM_TO_YEAR_MAP[r.semester] || "—"} · {r.semester || "—"}</span>
                          <span>🎉 {r.event_title}</span>
                        </div>
                        {r.note && <p className="text-[var(--color-text-muted)] text-xs mt-1">📝 {r.note}</p>}
                      </div>
                      <div className="text-right flex-shrink-0 flex flex-col items-end gap-2">
                        <div>
                          <p className="text-[var(--color-text-muted)] text-xs">
                            {r.created_at ? new Date(r.created_at).toLocaleDateString() : "—"}
                          </p>
                          <p className="text-[var(--color-text-muted)] text-xs">
                            {r.created_at ? new Date(r.created_at).toLocaleTimeString() : ""}
                          </p>
                        </div>
                        <button onClick={() => setConfirmRemoveReg(r)}
                          className="text-[var(--color-text-muted)] hover:text-red-400 transition-colors cursor-pointer text-xs">
                          🗑️ Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── ANNOUNCEMENTS ── */}
          {activeTab === "Announcements" && (
            <div className="space-y-4">
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5 space-y-3">
                <h3 className="text-[var(--color-text-primary)] font-semibold">📢 Post Announcement</h3>
                <div className="flex gap-3 flex-wrap">
                  <input value={annTitle} onChange={(e) => setAnnTitle(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handlePostAnnouncement()}
                    placeholder="Announcement text..."
                    className="flex-1 min-w-full sm:min-w-48 bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2.5 text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)] text-sm" />
                  <select value={annTag} onChange={(e) => setAnnTag(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2.5 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer">
                    {TAG_OPTIONS.map((t) => <option key={t}>{t}</option>)}
                  </select>
                </div>

                {/* Attachment — image, PDF or document (optional) */}
                <div onClick={() => annFileRef.current?.click()}
                  className={`w-full border border-dashed rounded-xl p-3 flex items-center gap-3 cursor-pointer
                    ${annFile ? "border-[var(--color-accent-solid)] bg-[var(--color-accent-soft-bg)]" : "border-[var(--color-border)]"}`}>
                  <span className="text-xl">{annFile ? (isImageFile(annFile.name) ? "🖼️" : "📄") : "📎"}</span>
                  <p className="text-[var(--color-text-secondary)] text-xs flex-1 truncate">
                    {annFile ? annFile.name : "Attach an image, PDF or document (optional)"}
                  </p>
                  {annFile && (
                    <button
                      onClick={(e) => { e.stopPropagation(); setAnnFile(null); if (annFileRef.current) annFileRef.current.value = ""; }}
                      className="text-[var(--color-text-muted)] hover:text-red-400 text-xs cursor-pointer flex-shrink-0">
                      ✕
                    </button>
                  )}
                  <input ref={annFileRef} type="file"
                    accept=".pdf,.doc,.docx,.ppt,.pptx,.png,.jpg,.jpeg,.webp"
                    onChange={(e) => e.target.files[0] && setAnnFile(e.target.files[0])}
                    className="hidden" />
                </div>

                {/* Announcement targeting — specific semester(s) or the whole branch */}
                <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-xl p-3 space-y-2">
                  <p className="text-[var(--color-text-secondary)] text-xs font-medium uppercase tracking-wider">Send To</p>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={annBranchWide}
                      onChange={toggleAnnBranchWide}
                      className="w-4 h-4 cursor-pointer accent-[var(--color-accent-solid)]"
                    />
                    <span className="text-[var(--color-text-primary)] text-sm font-medium">🏛️ Whole CSE(AIML) Branch (all semesters)</span>
                  </label>
                  <div className={`flex flex-wrap gap-2 ${annBranchWide ? "opacity-40 pointer-events-none" : ""}`}>
                    {SEM_OPTIONS.map((sem) => (
                      <button
                        key={sem}
                        type="button"
                        onClick={() => toggleAnnSemester(sem)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-all
                          ${annSemesters.includes(sem) ? "bg-[var(--color-accent-solid)] text-white" : "bg-[var(--color-bg-surface-alt)] text-[var(--color-text-secondary)]"}`}>
                        {sem}
                      </button>
                    ))}
                  </div>
                  {!annBranchWide && annSemesters.length === 0 && (
                    <p className="text-amber-400 text-xs">⚠ No semester selected — the announcement will still post, notifying all students.</p>
                  )}
                </div>

                <button
                  onClick={handlePostAnnouncement}
                  disabled={!annTitle.trim() || annPosting}
                  className="w-full px-4 py-2.5 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-40 text-white rounded-xl text-sm font-medium cursor-pointer">
                  {annPosting ? "⏳ Posting..." : "Post"}
                </button>
              </div>
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5 space-y-3">
                <h3 className="text-[var(--color-text-primary)] font-semibold">All Announcements ({announcements.length})</h3>
                {announcements.length === 0 && <p className="text-[var(--color-text-muted)] text-sm">No announcements yet.</p>}
                {announcements.map((a) => (
                  <div key={a.id} className="flex items-start justify-between gap-3 p-4 bg-[var(--color-bg-surface-alt)] rounded-xl border-l-4 border-blue-500">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <span className="text-xs px-2 py-0.5 bg-blue-500/20 text-blue-400 rounded-full">{a.tag}</span>
                        {(a.isBranchWide || (a.semesters && a.semesters.length > 0)) && (
                          <span className="text-xs px-2 py-0.5 bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)] rounded-full">
                            🎯 {a.isBranchWide ? "Whole Branch" : a.semesters.join(", ")}
                          </span>
                        )}
                      </div>
                      <p className="text-[var(--color-text-primary)] text-sm font-medium">{a.title}</p>
                      {a.fileUrl && (
                        isImageFile(a.fileName || a.fileUrl) ? (
                          <a href={a.fileUrl} target="_blank" rel="noreferrer">
                            <img src={a.fileUrl} alt={a.fileName || "Attachment"}
                              className="mt-2 max-h-40 rounded-lg border border-[var(--color-border)] object-cover" />
                          </a>
                        ) : (
                          <a href={a.fileUrl} target="_blank" rel="noreferrer" download={a.fileName}
                            className="inline-flex items-center gap-1 mt-2 px-2 py-1 bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)] rounded-lg text-xs font-medium hover:opacity-80">
                            📎 {a.fileName || "Attachment"}
                          </a>
                        )
                      )}
                      <p className="text-[var(--color-text-muted)] text-xs mt-1">{a.time} · Posted by {a.postedBy}</p>
                    </div>
                    <button onClick={() => removeAnnouncement(a.id)}
                      className="text-[var(--color-text-muted)] hover:text-red-400 cursor-pointer text-sm flex-shrink-0">🗑️</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── NOTICE BOARD ── */}
          {activeTab === "Notice Board" && (
            <div className="space-y-4">
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5 space-y-3">
                <h3 className="text-[var(--color-text-primary)] font-semibold">📢 Post Notice</h3>
                <input
                  value={noticeTitle}
                  onChange={(e) => setNoticeTitle(e.target.value)}
                  placeholder="Notice title..."
                  className="w-full bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2.5 text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)] text-sm"
                />
                <textarea
                  value={noticeContent}
                  onChange={(e) => setNoticeContent(e.target.value)}
                  placeholder="Notice details (optional)..."
                  rows={3}
                  className="w-full bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2.5 text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)] text-sm resize-none"
                />
                <div onClick={() => noticeFileRef.current?.click()}
                  className={`w-full border border-dashed rounded-xl p-3 flex items-center gap-3 cursor-pointer
                    ${noticeFile ? "border-[var(--color-accent-solid)] bg-[var(--color-accent-soft-bg)]" : "border-[var(--color-border)]"}`}>
                  <span className="text-xl">{noticeFile ? "📄" : "📎"}</span>
                  <p className="text-[var(--color-text-secondary)] text-xs flex-1">
                    {noticeFile ? noticeFile.name : "Attach a PDF, image, or other resource (optional) — or leave blank for a plain message"}
                  </p>
                  {noticeFile && (
                    <button
                      onClick={(e) => { e.stopPropagation(); setNoticeFile(null); if (noticeFileRef.current) noticeFileRef.current.value = ""; }}
                      className="text-[var(--color-text-muted)] hover:text-red-400 text-xs cursor-pointer flex-shrink-0">
                      ✕
                    </button>
                  )}
                  <input ref={noticeFileRef} type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.png,.jpg,.jpeg"
                    onChange={(e) => e.target.files[0] && setNoticeFile(e.target.files[0])} className="hidden" />
                </div>

                {/* Notice targeting — specific semester(s) or the whole branch */}
                <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-xl p-3 space-y-2">
                  <p className="text-[var(--color-text-secondary)] text-xs font-medium uppercase tracking-wider">Send To</p>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={noticeBranchWide}
                      onChange={toggleNoticeBranchWide}
                      className="w-4 h-4 cursor-pointer accent-[var(--color-accent-solid)]"
                    />
                    <span className="text-[var(--color-text-primary)] text-sm font-medium">🏛️ Whole CSE(AIML) Branch (all semesters)</span>
                  </label>
                  <div className={`flex flex-wrap gap-2 ${noticeBranchWide ? "opacity-40 pointer-events-none" : ""}`}>
                    {SEM_OPTIONS.map((sem) => (
                      <button
                        key={sem}
                        type="button"
                        onClick={() => toggleNoticeSemester(sem)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-all
                          ${noticeSemesters.includes(sem) ? "bg-[var(--color-accent-solid)] text-white" : "bg-[var(--color-bg-surface-alt)] text-[var(--color-text-secondary)]"}`}>
                        {sem}
                      </button>
                    ))}
                  </div>
                  {!noticeBranchWide && noticeSemesters.length === 0 && (
                    <p className="text-amber-400 text-xs">⚠ No semester selected — the notice will still post, but without semester targeting.</p>
                  )}
                </div>

                <div className="flex gap-3 flex-wrap">
                  <select
                    value={noticeTag}
                    onChange={(e) => setNoticeTag(e.target.value)}
                    className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2.5 text-[var(--color-text-primary)] text-sm focus:outline-none cursor-pointer"
                  >
                    {["Notice", "Exam", "Event", "Holiday", "Urgent", "Other"].map((t) => <option key={t}>{t}</option>)}
                  </select>
                  {noticeTag === "Other" && (
                    <input
                      value={noticeCustomTag}
                      onChange={(e) => setNoticeCustomTag(e.target.value)}
                      placeholder="Type your custom notice type..."
                      className="bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2.5 text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)] text-sm min-w-40"
                    />
                  )}
                  <button
                    onClick={handlePostNotice}
                    disabled={!noticeTitle.trim() || noticePosting}
                    className="flex-1 px-4 py-2.5 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-40 text-white rounded-xl text-sm font-medium cursor-pointer"
                  >
                    {noticePosting ? "⏳ Posting..." : "📌 Post Notice"}
                  </button>
                </div>
              </div>

              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5 space-y-3">
                <h3 className="text-[var(--color-text-primary)] font-semibold">All Notices ({notices.length})</h3>
                {notices.length === 0 && <p className="text-[var(--color-text-muted)] text-sm">No notices posted yet.</p>}
                {notices.map((n) => (
                  <div key={n.id} className="flex items-start justify-between gap-3 p-4 bg-[var(--color-bg-surface-alt)] rounded-xl border-l-4 border-[var(--color-accent-solid)]">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs px-2 py-0.5 bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)] rounded-full">{n.tag}</span>
                        <span className="text-xs px-2 py-0.5 bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)] rounded-full capitalize">{n.postedRole}</span>
                        {(n.isBranchWide || (n.semesters && n.semesters.length > 0)) && (
                          <span className="text-xs px-2 py-0.5 bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)] rounded-full">
                            🎯 {n.isBranchWide ? "Whole Branch" : n.semesters.join(", ")}
                          </span>
                        )}
                      </div>
                      <p className="text-[var(--color-text-primary)] text-sm font-medium">{n.title}</p>
                      {n.content && <p className="text-[var(--color-text-secondary)] text-xs mt-1">{n.content}</p>}
                      {n.fileUrl && (
                        <a href={n.fileUrl} target="_blank" rel="noreferrer" download={n.fileName}
                          className="inline-flex items-center gap-1 mt-2 px-2 py-1 bg-[var(--color-accent-soft-bg)] text-[var(--color-accent-soft-text)] rounded-lg text-xs font-medium hover:opacity-80">
                          📎 {n.fileName || "Attachment"}
                        </a>
                      )}
                      <p className="text-[var(--color-text-muted)] text-xs mt-1">{n.date} {n.time} · Posted by {n.postedBy}</p>
                    </div>
                    <button onClick={() => removeNotice(n.id)}
                      className="text-[var(--color-text-muted)] hover:text-red-400 cursor-pointer text-sm flex-shrink-0">🗑️</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── GALLERY ── */}
          {activeTab === "Gallery" && (
            <div className="space-y-4">
              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5 space-y-3">
                <h3 className="text-[var(--color-text-primary)] font-semibold">📸 Upload Photo</h3>
                <input
                  value={galleryCaption}
                  onChange={(e) => setGalleryCaption(e.target.value)}
                  placeholder="Caption..."
                  className="w-full bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-4 py-2.5 text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent-solid)] text-sm"
                />
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => e.target.files[0] && setGalleryFile(e.target.files[0])}
                  className="w-full text-[var(--color-text-secondary)] text-sm"
                />
                <button
                  onClick={handleUploadGalleryPhoto}
                  disabled={!galleryCaption.trim() || !galleryFile || galleryUploading}
                  className="w-full py-3 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-40 text-white rounded-xl text-sm font-semibold cursor-pointer"
                >
                  {galleryUploading ? "⏳ Uploading..." : "📤 Upload to Gallery"}
                </button>
              </div>

              <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-5">
                <h3 className="text-[var(--color-text-primary)] font-semibold mb-4">Gallery ({gallery.length})</h3>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {gallery.length === 0 && <p className="text-[var(--color-text-muted)] text-sm col-span-4">No photos uploaded yet.</p>}
                  {gallery.map((g) => (
                    <div key={g.id} className="bg-[var(--color-bg-surface-alt)] rounded-xl overflow-hidden border border-[var(--color-border)] group relative">
                      {g.url ? (
                        <img src={g.url} alt={g.caption} className="w-full h-32 object-cover" />
                      ) : (
                        <div className="w-full h-32 bg-[var(--color-bg-hover)] flex items-center justify-center text-3xl">🖼️</div>
                      )}
                      <div className="p-2">
                        <p className="text-[var(--color-text-primary)] text-xs font-medium truncate">{g.caption}</p>
                        <p className="text-[var(--color-text-muted)] text-xs">{g.uploadedBy}</p>
                      </div>
                      <button
                        onClick={() => removeGalleryPhoto(g.id)}
                        className="absolute top-2 right-2 w-6 h-6 bg-black/60 hover:bg-red-600 rounded-lg flex items-center justify-center text-white text-xs cursor-pointer opacity-0 group-hover:opacity-100 transition-all"
                      >
                        🗑️
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

        </main>
      </div>

      {/* Change Semester Modal */}
      {changeSemStudent && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-[var(--color-text-primary)] font-bold text-lg mb-2">Change Semester</h3>
            <p className="text-[var(--color-text-secondary)] text-sm mb-1">
              Student: <span className="text-[var(--color-text-primary)] font-medium">{changeSemStudent.name}</span>
            </p>
            <p className="text-[var(--color-text-muted)] text-xs mb-4">
              Current: {changeSemStudent.year || "—"} · {changeSemStudent.sem || "—"}
            </p>

            <label className="text-[var(--color-text-secondary)] text-xs block mb-1">Correct semester</label>
            <select
              value={changeSemIdx}
              onChange={(e) => setChangeSemIdx(e.target.value)}
              disabled={changeSemSaving}
              className="w-full bg-[var(--color-bg-surface-alt)] border border-[var(--color-border)] rounded-xl px-3 py-2.5 text-[var(--color-text-primary)] text-sm cursor-pointer mb-3 disabled:opacity-50">
              {changeSemIdx === "" && <option value="">Select semester</option>}
              {SEM_SEQUENCE.map((s, i) => (
                <option key={s.sem} value={String(i)}>{s.year} · {s.sem}</option>
              ))}
            </select>

            <p className="text-[var(--color-text-muted)] text-xs mb-6">
              Only the year and semester change. Marks, attendance and other records are kept. The student sees the new
              semester after logging in again.
            </p>

            <div className="flex gap-3">
              <button onClick={() => setChangeSemStudent(null)} disabled={changeSemSaving}
                className="flex-1 py-2.5 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-primary)] rounded-xl text-sm cursor-pointer disabled:opacity-50">
                Cancel
              </button>
              <button
                onClick={executeChangeSem}
                disabled={
                  changeSemSaving ||
                  changeSemIdx === "" ||
                  (SEM_SEQUENCE[Number(changeSemIdx)]?.year === changeSemStudent.year &&
                   SEM_SEQUENCE[Number(changeSemIdx)]?.sem === changeSemStudent.sem)
                }
                className="flex-1 py-2.5 bg-[var(--color-accent-solid)] hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-xl text-sm font-semibold cursor-pointer">
                {changeSemSaving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Bulk Promote Modal */}
      {confirmBulkPromote && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-[var(--color-text-primary)] font-bold text-lg mb-2">Confirm Bulk Promotion</h3>
            <p className="text-[var(--color-text-secondary)] text-sm mb-2">
              Promote <span className="text-[var(--color-text-primary)] font-medium">{confirmBulkPromote.students.length}</span> active student(s) from{" "}
              <span className="text-[var(--color-text-primary)] font-medium">{confirmBulkPromote.fromSem}</span> to{" "}
              <span className="text-[var(--color-text-primary)] font-medium">{confirmBulkPromote.toSem}</span>?
            </p>
            <p className="text-[var(--color-text-muted)] text-xs mb-6">
              Detained, dropout, and transferred students in {confirmBulkPromote.fromSem} are not affected. Marks and attendance are preserved.
            </p>
            <div className="flex gap-3">
              <button onClick={() => setConfirmBulkPromote(null)}
                className="flex-1 py-2.5 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-primary)] rounded-xl text-sm cursor-pointer">
                Cancel
              </button>
              <button onClick={executeBulkPromote} disabled={bulkPromoting}
                className="flex-1 py-2.5 bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white rounded-xl text-sm font-semibold cursor-pointer">
                {bulkPromoting ? "Promoting..." : "Confirm Promote"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Remove Registration Modal */}
      {confirmRemoveReg && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-[var(--color-text-primary)] font-bold text-lg mb-2">Remove Registration</h3>
            <p className="text-[var(--color-text-secondary)] text-sm mb-2">
              Remove <span className="text-[var(--color-text-primary)] font-medium">{confirmRemoveReg.student_name}</span>'s registration for{" "}
              <span className="text-[var(--color-text-primary)] font-medium">{confirmRemoveReg.event_title}</span>?
            </p>
            <p className="text-[var(--color-text-muted)] text-xs mb-6">
              This only removes their event registration — it does not affect their account or other data.
            </p>
            <div className="flex gap-3">
              <button onClick={() => setConfirmRemoveReg(null)}
                className="flex-1 py-2.5 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-primary)] rounded-xl text-sm cursor-pointer">
                Cancel
              </button>
              <button onClick={handleRemoveRegistration}
                className="flex-1 py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-sm font-semibold cursor-pointer">
                Remove
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Action Modal */}
      {confirmAction && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-[var(--color-text-primary)] font-bold text-lg mb-2">Confirm Action</h3>
            <p className="text-[var(--color-text-secondary)] text-sm mb-2">{confirmAction.label}</p>
            <p className="text-[var(--color-text-muted)] text-xs mb-6">
              Student: <span className="text-[var(--color-text-primary)] font-medium">
                {students.find((s) => s.id === confirmAction.studentId)?.name || confirmAction.studentId}
              </span>
            </p>
            <div className="flex gap-3">
              <button onClick={() => setConfirmAction(null)}
                className="flex-1 py-2.5 bg-[var(--color-bg-surface-alt)] hover:opacity-80 text-[var(--color-text-primary)] rounded-xl text-sm cursor-pointer">
                Cancel
              </button>
              <button onClick={executeAction}
                className="flex-1 py-2.5 bg-[var(--color-accent-solid)] hover:opacity-90 text-white rounded-xl text-sm font-semibold cursor-pointer">
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}