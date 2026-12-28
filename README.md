# Othoba Analytics — E-Commerce Price & History Engine

Othoba online shopping scraper, SQLite history archive, and static web dashboard.

---

<!-- launch -->
## 🎬 Launch film

<p align="center">
  <a href="https://ranehal.github.io/Othoba-analytics/launch.mp4"><img src=".github/media/launch.gif" width="100%" alt="Othoba Analytics launch film, silent preview. Select it to open the full film with sound."></a>
</p>

<p align="center">
  <b><a href="https://ranehal.github.io/Othoba-analytics/">Open the live dashboard</a></b> ·
  <a href="https://ranehal.github.io/Othoba-analytics/launch.mp4">Watch the full film with sound</a> (1080p, 21 s) ·
  <a href=".github/media/SPEC.md">Read the film spec</a>
</p>

A loom. Threads weave the pattern, the product photo, the price line and the page itself.

## 🌐 The dashboard

<table>
  <tr>
    <td width="76%"><a href="https://ranehal.github.io/Othoba-analytics/"><img src=".github/media/launch-desktop.jpg" alt="Othoba Analytics on a desktop screen"></a></td>
    <td width="24%"><a href="https://ranehal.github.io/Othoba-analytics/"><img src=".github/media/launch-phone.jpg" alt="Othoba Analytics on a phone"></a></td>
  </tr>
</table>

Indigo cloth with stitched borders. The first products appear after the first of seven data files, and the rest load in the background. It adapts to desktop, tablet and phone.

In the data behind the film (17 April 2026 to 27 December 2026): **244,542** products, **17,650** with a price that moved, **5,218** at a real low. A price counts as a low only if it has been at least 3% and ৳1 higher before.

> Othoba's server refuses many of its product photos to other websites. Those products show a placeholder.

---

## 🛠️ Features & Architecture

- **Automated Price Tracking**: Scrapes live catalog prices and logs historical deltas.
- **Fast Interactive UI**: Clean, responsive frontend with search, filters, and movers panels.
- **Automated GitHub Pipeline**: Continuous scraping and daily snapshot deployments via GitHub Actions & Kaggle orchestrator.

## ⚡ Local Run Instructions

```bash
# Run the scraper entry point
python scraper.py

# Serve dashboard locally
python -m http.server 8000
```
