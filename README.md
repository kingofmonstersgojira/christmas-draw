# Christmas Draw

A mobile-first Secret Santa and Christmas party invitation. The organizer creates a group, sets the budget, gift themes, and party details, then sends one link. People join that group, vote on a theme, and write the gift they want after the vote closes.

Live site: https://christmas-draw-livid.vercel.app

## Stack

Node.js, Express, and SQLite. On Vercel, the database file is saved with Vercel Blob so the draw survives between visits.

## Run locally

```bash
npm install
npm start
```

Open http://localhost:3000. The organizer page creates a gathering code and a 4-digit admin PIN. The family link looks like http://localhost:3000/g/your-code.
