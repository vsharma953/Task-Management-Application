# TaskFlow: Task Management Application

A full-stack web app for creating, updating and tracking tasks.

## Features
- Sign up, log in, log out (passwords hashed with bcrypt, HttpOnly session cookie)
- Authorization: each user can see and change only their own tasks
- Create, read, update and delete tasks, with status, priority and due date
- Real-time updates across open tabs and devices using WebSockets
- Search, priority filter, progress bar, overdue highlighting
- Responsive layout for desktop and mobile

## Tech stack
HTML, CSS, JavaScript · Node.js, Express · SQLite (built into Node) · WebSocket (`ws`)

## How to run
Needs **Node.js 22.13 or newer** (check with `node -v`).

    npm install
    npm start

Open http://localhost:3000. The database file `taskflow.db` is created automatically.
An "ExperimentalWarning" about SQLite may appear; it is safe to ignore.

To see live updates, log in to the same account in two browser windows.

## API
| Method | URL | Purpose |
|---|---|---|
| POST | /api/auth/register | Create account |
| POST | /api/auth/login | Log in |
| POST | /api/auth/logout | Log out |
| GET | /api/auth/me | Current user |
| GET | /api/tasks | List my tasks |
| POST | /api/tasks | Create task |
| PUT | /api/tasks/:id | Update task |
| DELETE | /api/tasks/:id | Delete task |

## Structure
    server.js          Backend: database, auth, API, WebSocket
    public/index.html  Page layout
    public/style.css   Styling and responsive rules
    public/app.js      Frontend logic
