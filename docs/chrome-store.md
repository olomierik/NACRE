# Chrome Web Store listing

Build and zip:

```
pnpm --filter ./apps/extension build:store
```

Zip the **contents** of `apps/extension/dist` (so `manifest.json` is at the top of the zip) and
upload it at https://chrome.google.com/webstore/devconsole. A developer account costs $5 once.

## Store listing

- **Name:** Privex Skills
- **Category:** Productivity → Workflow & Planning
- **Language:** English
- **Short description** (from the manifest): Run tested AI skills on the page you are reading. See
  each skill's score first. Failed runs are free.
- **Description:**

  > Privex Skills puts a marketplace of AI skills beside the page you are reading.
  >
  > A skill does one job: turn an invoice into data, sort expenses, find the bugs in a function,
  > pull the actions out of meeting notes. Privex runs each skill's test cases itself and shows
  > the score before you use it.
  >
  > • Search skills and see how many of their tests pass
  > • Run one on the text you selected, the whole page, or text you paste
  > • Most paid skills give a few free tries first
  > • A run that fails costs nothing
  > • Set how much the extension may spend per day and per run, and disconnect it any time
  >
  > You need a Privex Labs account (free). Paid skills use credit you add on privex.world.
  >
  > Nothing is read from a page until you press a button, and only the text in the box is sent.

- **Screenshots:** 1280×800, taken from the real side panel with live skills.
- **Privacy policy:** https://privex.world/privacy
- **Homepage:** https://privex.world

## Privacy tab

- **Single purpose:** Find AI skills on the Privex marketplace and run one on text the user picks
  from the current page or types.
- **Why each permission:**
  - `sidePanel`: the extension's interface is a side panel.
  - `activeTab`, `scripting`: read the selected text or the page text of the current tab, only
    when the user presses "Use selected text" or "Use whole page".
  - `contextMenus`: the right-click entry "Use a Privex skill on …" for selected text.
  - `storage`: keeps the sign-in token on this device.
  - `identity`: opens the Privex sign-in window (OAuth).
  - Host `https://api.privex.world/*`: the Privex API that lists and runs skills.
- **Remote code:** no. All code is in the package.
- **Data collected:** authentication information (the sign-in token) and website content (the text
  the user chooses to run a skill on). It is not sold, not used for advertising or credit checks,
  and used only to run the skill.
