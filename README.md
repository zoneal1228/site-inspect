# Site Inspect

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
