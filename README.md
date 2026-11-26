# CSE (AI/ML) LMS

A full-featured, installable Learning Management System built for the CSE (AI & ML) department.

Live app: https://cse-aiml-lms-app.vercel.app

The app is live and in active use, with 100+ active users (students and faculty). It installs on both Android and iPhone as a Progressive Web App (PWA).

---

## Table of Contents

1. The Problem
2. The Solution
3. Roles and Sidebar Navigation
4. Key Features
5. Tech Stack
6. System Design
7. Project Structure
8. Getting Started
9. Environment Variables
10. Deployment
11. Install as an App
12. Roadmap
13. Author

---

## 1. The Problem

Day-to-day academic life in a college department runs on scattered tools:

- Timetables and notices are shared on WhatsApp groups and paper notice boards.
- Notes and question papers live in random Drive links and forwarded PDFs.
- Internal marks are handed over through spreadsheets.
- Attendance comes as college PDFs that students cannot easily read.
- Placement updates are announced verbally and get lost in chat history.

Students miss notices buried in group chats, faculty re-upload the same material every semester, and marks and attendance reach students late or not at all. There is no single trusted place that knows who a student is, which semester they are in, and what is relevant to them right now.

## 2. The Solution

CSE (AI/ML) LMS is one installable web app for the whole department. Every user signs in once, lands on a dashboard built for their role, and sees only what is relevant to them, filtered automatically by their current semester.

Because it is a PWA, students install it straight from the browser. No app store and no friction.

---

## 3. Roles and Sidebar Navigation

The app has four role-based dashboards. Each role gets its own sidebar, and users with more than one role can switch between them from inside the app.

### Student sidebar
- Dashboard (quick access to Timetable, Drives, upcoming events, assignments)
- Timetable
- Notes / Subjects
- Assignments
- My Marks
- My Attendance
- Question Papers
- Notice Board
- Placements
- Settings (theme, Help & Support, Danger Zone)

### Faculty sidebar
- Dashboard
- Subjects and Study Material
- Assignments
- Internal Marks (configure internals, bulk upload, publish / unpublish)
- Attendance (upload)
- Notice Board (target selected semesters or the whole branch)
- Settings

### Admin sidebar
Admin has overall control of the LMS.
- Dashboard (overview of the whole system)
- User Management (students and faculty, semester correction and promotion)
- Marks and Attendance (oversight and bulk attendance upload)
- Announcements (with attachments)
- Placements
- Settings

> Note: the item names above reflect the features built so far. Edit them to match the exact labels in your sidebar component.

---

## 4. Key Features

### Authentication and Access
- Phone OTP login through Firebase, with number normalization helpers.
- Email OTP during registration, delivered through Brevo transactional email.
- Forgot-password flow through Firebase.
- Role-based access with a `user_roles` table in Supabase.
- Role switching for users who hold multiple roles.
- Clear Account Data (Settings, Danger Zone): wipes Firestore and Supabase data and removes the Firebase Auth account, so the same email can register again.

### Student Experience
- Semester-aware by design. A student's current semester automatically filters Timetable, Notes, Assignments, Marks and Attendance. There are no manual semester pickers.
- History is preserved. Previous-semester data stays in the database, and previous question papers remain accessible regardless of the current semester.
- Dashboard quick access, real-time upcoming events and an assignments overview.
- Dark and light theme using CSS custom properties.

### Faculty Tools
- Internal marks management with per-internal configuration, CSV and Excel bulk upload, and publish or unpublish per internal. Students only see published marks.
- Attendance upload.
- Notice board targeting for chosen semesters or the whole branch.
- Assignment and study material management.

### Admin Controls
- Full control over users, roles and academic data across the LMS.
- Admin-only semester correction and promotion for students.
- Marks and attendance oversight.
- Announcements with attachments.
- New-user alerts: whenever a new user of any role (student, faculty, placement or admin) registers and logs in, a "New user logged in" card appears on the admin dashboard with their full details. It stays until the admin clicks the tick to mark it seen, and that choice is saved in the database.

### Placements
- Placement status tracking and toggling.
- Placement file uploads stored in Supabase Storage.

### Notifications and PWA
- Push notifications through Firebase Cloud Messaging, sent from a FastAPI backend using firebase-admin.
- Installable on iOS and Android through vite-plugin-pwa and Workbox.

### AI Support Agent
- A floating help button opens a chat popup.
- Powered by Groq and grounded only in a fixed LMS knowledge base.
- Each user gets 3 questions, resetting after a few hours.

---

## 5. Tech Stack

- Frontend: React, Vite, Tailwind CSS v4
- PWA: vite-plugin-pwa, Workbox
- Authentication: Firebase Authentication (phone OTP, password reset), Email OTP through Brevo
- Realtime and app data: Firebase Firestore (asia-south1)
- Relational data and storage: Supabase (PostgreSQL, Storage)
- Media: Cloudinary
- Push notifications: Firebase Cloud Messaging
- Backend: FastAPI (Python), firebase-admin
- AI: Groq API
- Hosting: Vercel (frontend), Render (backend)

---

## 6. System Design

### Architecture

The React PWA talks directly to Firebase (auth and Firestore), Supabase (PostgreSQL and Storage) and Cloudinary. Anything that needs privileged credentials goes through the FastAPI backend: email OTP, push notifications, account deletion and the AI support agent. The backend then talks to Brevo, Firebase Admin and Groq.

```
                    +----------------------------+
                    |   React PWA (Vercel)       |
                    |   Vite + Tailwind          |
                    +----------------------------+
                      |        |         |      |
        +-------------+        |         |      +--------------+
        |                      |         |                     |
 +--------------+   +---------------+  +------------+   +---------------+
 | Firebase     |   | Supabase      |  | Cloudinary |   | FastAPI       |
 | Auth         |   | PostgreSQL    |  | (media)    |   | (Render)      |
 | Firestore    |   | Storage       |  +------------+   +---------------+
 | FCM          |   +---------------+                     |      |     |
 +--------------+                                         |      |     |
        ^                                                 |      |     |
        |                                          Brevo (email) | Groq (AI)
        +----------------- firebase-admin -----------------------+
```

### Design decisions

- Firebase handles identity and real-time data. Supabase handles structured academic records such as attendance, marks, roles and faculty-subject mapping, where joins and constraints matter.
- A thin FastAPI backend does the privileged work, so secrets never reach the browser.
- The student's current semester is the single source of truth. It is set at registration and changed only by an admin. Every student-facing screen filters from it.
- Marks are publish-gated. Faculty can upload and review privately, and students only read published internals.
- The AI agent answers only from a curated knowledge base and is rate-limited per user.
- The stack is free-tier friendly, and email OTP is sent asynchronously to keep it fast.

### Account deletion flow

1. The user opens Settings, Danger Zone, Clear Account Data and confirms in the modal.
2. The client clears Firestore data and Supabase data.
3. The client calls `/account/delete-account` on the FastAPI backend.
4. The backend deletes the user from Firebase Auth.
5. The email is free to register again.

---

## 7. Project Structure

```
CSE-AIML---LMS-APP/
|-- backend/          FastAPI service (email OTP, push, account deletion, AI agent)
|-- public/           Static assets, PWA icons, manifest
|-- src/              React app (pages, dashboards, contexts, components)
|-- dev-dist/         PWA dev build output
|-- index.html
|-- vite.config.js    Vite and PWA configuration
|-- eslint.config.js
|-- package.json
```

---

### One-time database setup for new-user alerts

Run this once in the Supabase SQL editor. Existing users are marked as seen, so only new registrations trigger alerts:

```sql
alter table profiles add column if not exists admin_acknowledged boolean;
update profiles set admin_acknowledged = true where admin_acknowledged is null;
alter table profiles alter column admin_acknowledged set default false;
```

---

## 8. Getting Started

### Prerequisites
- Node.js 18 or newer
- Python 3.10 or newer
- A Firebase project (Auth, Firestore and FCM enabled)
- A Supabase project
- Accounts for Cloudinary, Brevo and Groq (all have free tiers)

### Clone

```bash
git clone https://github.com/ranc5291-dotcom/CSE-AIML---LMS-APP.git
cd CSE-AIML---LMS-APP
```

### Run the frontend

```bash
npm install
npm run dev
```

The app runs at http://localhost:5173

### Run the backend

```bash
cd backend
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --reload
```

The API runs at http://localhost:8000 and interactive docs are at /docs.

---

## 9. Environment Variables

Names below are illustrative. Match them to the variables your code reads.

Frontend (`.env`):

```env
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
VITE_FIREBASE_VAPID_KEY=
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
VITE_CLOUDINARY_CLOUD_NAME=
VITE_CLOUDINARY_UPLOAD_PRESET=
VITE_API_URL=http://localhost:8000
```

Backend (`backend/.env`):

```env
FIREBASE_SERVICE_ACCOUNT=
BREVO_API_KEY=
BREVO_SENDER_EMAIL=
GROQ_API_KEY=
ALLOWED_ORIGINS=http://localhost:5173
```

Never commit `.env` files or service-account JSON.

---

## 10. Deployment

- Frontend: Vercel, auto-deploys from `main`.
- Backend: Render free web service, auto-deploys from `main`. The free instance sleeps after about 15 minutes of inactivity, so the first request after a pause can be slow.
- Database and storage: Supabase.
- Auth, push and realtime: Firebase (Firestore in asia-south1).

---

## 11. Install as an App

Android (Chrome): open the app and tap Install app, or use the menu and choose Add to Home screen.

iPhone (Safari): open the app, tap Share, then Add to Home Screen.

If the install option does not appear, the link was probably opened inside an in-app browser (WhatsApp, Instagram, Google Lens). Open it in Chrome or Safari instead.

---

## 12. Roadmap

- Lighthouse performance and mobile responsiveness pass (target 90+ in all categories)
- Review step before publishing attendance and marks uploads, listing students missing from the file
- College attendance PDF parsing alongside Excel upload
- Default Excel template for bulk marks upload
- Announcement attachments (image, PDF, docs)
- Multi-semester targeting for the notice board

---

## 13. Author

H N Charan (Ram)
Final-year B.E. CSE (AI/ML), East West Institute of Technology, Bengaluru

GitHub: https://github.com/ranc5291-dotcom