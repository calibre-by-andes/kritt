# Kritt guided demos

Four fictional meetings. Each folder is precomputed data that the public player at `/demo` replays on the live screen: the business case, Say next, and the Present window. No AI or speech service runs while someone watches. `audio.mp3` is a recording, played with an ordinary audio element.

Companies and people are invented. Harbor is the seller. There are no prices.

| id | what it shows | length |
|---|---|---|
| `harbor-workshop` | A 75 minute workshop compressed to about 6 minutes. The case, Say next and Present, including Whole case, fill in as the room talks. | 6 min |
| `en-discovery-calderwell` | English discovery. Four voices, two Harbor and two client, labelled by name and side. Confirmed against Hypothesis, and Fit, Value, Power, Plan. | 5.5 min |
| `nb-kickoff-fjellbro` | Norwegian kickoff. The same live board and Say next, in Norwegian. Captions have English beside them. | 5 min |
| `present-whole-case` | A short follow-on that walks the Present window and Whole case, including a gap, Hide, Pause and Blank. | 3 min |

Rebuild the timelines from `scripts/live-demo-scenes.ts` (this does not call a model, and it does not touch `audio.mp3`):

```
npx tsx scripts/build-live-demos.ts
```

## Audio

The public extract ships no audio. Add your own `audio.mp3` to a folder to voice it; without it the screen replays on a silent clock.

| demo | speaker | side | voice | voice id |
|---|---|---|---|---|
| harbor-workshop, present-whole-case | Sigrid Holm | seller | Alice - Clear, Engaging Educator | `Xb7hH8MSUJpSbSDYk0k2` |
| harbor-workshop, present-whole-case | Eline Voss | client | Laura - Calm Warm British female | `nLLW6LkVhmOg5RTpbnYS` |
| harbor-workshop, present-whole-case | Petter Aune | client | Archer - Conversational | `Fahco4VZzobUeiPqni1S` |
| en-discovery-calderwell | Mara Ellison | seller | Mel - Warm, Professional, Educational, Informative | `S4nguEX1VTAu3fNbnGzT` |
| en-discovery-calderwell | Jon Park | seller | Chris - Charming, Down-to-Earth | `iP95p4xoKVk53GoZ742B` |
| en-discovery-calderwell | Helen Crowe | client | Ria - Studio Quality | `nVNTDFWUnYkCOXkCfwNc` |
| en-discovery-calderwell | Adeel Rahman | client | Eric - Smooth, Trustworthy | `cjVigY5qzO86Huf0OWal` |
| nb-kickoff-fjellbro | Ingrid Solberg | seller | Nadia K | `BRY5wALXFkJsxVM6sEOH` |
| nb-kickoff-fjellbro | Torleif Moen | client | Erik | `EpYEY8MWJrUGskHBoNMA` |

One overlap is left as voiced. In `harbor-workshop`, line 3 runs 0.327s into line 4: Sigrid is still finishing when Eline's line starts at 28.8s. The script, the timeline and the audio all use 28.8s. Moving the picture later would put the board behind her voice.

To build the files again (existing ElevenLabs account only, no new signup):

```
ELEVENLABS_API_KEY=… npx tsx scripts/voice-demos.ts
```

The script places each line at the timestamp in `script.txt` and never prints the key. With no key set, it exits without writing audio. An Azure key is a fallback only, and only for a speaker that still has `azure_voice` in `meta.json`.
