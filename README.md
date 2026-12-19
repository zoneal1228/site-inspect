# McKinley Facilities

Formerly "Site Inspect". Inspections and projects for McKinley facilities teams.

A simple iPhone web app for property inspections at McKinley multifamily communities.

- **Add photo** opens the camera. While you shoot, the phone's GPS is read and turned into a street address (via OpenStreetMap).
- Dictate the issue with the **Dictate** button, or the 🎤 on the keyboard.
- The building/unit you type carries over to the next photo.
- **Report → Share** sends every photo with the address, unit, time and note stamped on it, plus a text summary (to Mail, Messages, Files, etc.).
- **Report → Print / Save as PDF** makes a printable report.
- Works offline. Addresses that couldn't be looked up offline are filled in once you're back online.

## McKinley properties
`props.js` lists every McKinley community (name, address, map coordinates, photo) taken from the property pages on mckinley.com. The app uses it to:
- suggest the nearest property when you start an inspection,
- file each photo under the property you're standing at (or offer it if you've moved to another one),
- fall back to the property's address when there's no signal,
- show each property's official address in reports.

When properties are added or renamed on mckinley.com, `props.js` needs to be refreshed.

Data is stored only on the phone. Share or save a report to keep a copy elsewhere.

## Install on iPhone
1. Open the site's link in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Open it from the Home Screen and allow **Location** and **Camera** when asked.


## Projects
The **Inspections | Projects** switch at the top of the home screen opens a running list of your open projects, to pull up on calls. The app opens to whichever side you used last.

- **+ New project**: name, McKinley property (picked from the list, which fills in its address), status (Active / On hold / Done), high-priority flag, next step and details.
- **+ Add update**: a dated note (tap 🎤 on the keyboard to dictate) with any number of photos, from the camera or your library. You can change the next step at the same time.
- The list shows each project's latest update and next step, priority projects first. Filter by Open / Active / On hold / Done, or search.
- **PDF** exports open, active or all projects, with updates from the last 7–90 days or all, with or without photos, and opens the share sheet. Each project's ••• menu can also share a PDF of just that project.

Projects are stored on the phone, separately from inspections, and the Backup card on the Inspections side saves and restores both in one file. `projects.js` holds this part of the app.

Fonts: Barlow (fonts/), SIL Open Font License 1.1 — see fonts/OFL.txt.
