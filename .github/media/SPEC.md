# Othoba Analytics: launch film spec

**Goal.** Make a catalogue of a quarter million things feel like one piece of cloth.

**Idea.** A loom. Threads weave the pattern, the product photo, the price line and the page itself.

## Output

1920 × 1080, 30 fps, 21 s (630 frames), H.264 with AAC sound, no voiceover. Built as HTML with a paused GSAP timeline and rendered frame by frame with HyperFrames.

## Time

Music at 86.65 BPM: one beat is 0.692 s, or 20.8 frames. Cuts and landings are placed against that beat.

## Look

- Indigo `#1f2460`, coral `#ff8f7d`, marigold `#ffd27a`, cotton `#f7f3e8`
- Young Serif, Mukta 700
- 48 warp threads, 27 weft threads

## Motion

- Warp falls, weft shoots from alternate sides, 0.05 s apart
- Photos are cut in a 10 × 10 check: odd squares come from above, even ones from the side
- Running stitches: 26 px on, 34 px off
- Titles stand still once they have landed; the end card holds

## Shots

| Time | Frames | What happens |
|---|---|---|
| 0 to 3.5 s | 0 to 104 | The cloth weaves itself. 244,542 things |
| 3.5 to 9 s | 105 to 269 | Travello luggage woven in; its thread climbs to ৳7,400 and drops to ৳5,865 |
| 9 to 12.9 s | 270 to 386 | Four bolts unroll: cakes, pizza, ramen |
| 12.9 to 15.6 s | 387 to 467 | 17,650 prices moved, 5,218 at a true low |
| 15.6 to 17.9 s | 468 to 536 | The real search bar and totals, woven |
| 17.9 to 21 s | 537 to 629 | End card: "Follow the thread." |

## Not allowed

No fabric photos, no paper texture, no particles. No dark void with a glow, no purple gradient, no invented numbers or reviews.

## Facts

- Every price, date and total comes from this repo's own recorded data. The dashboard on screen is the live page.
- A price counts as a low only if it has been at least 3% and ৳1 higher before.

## Sound

Music: Mixkit, free licence. Effects: Pixabay licence. The sounds sit on visible actions.
