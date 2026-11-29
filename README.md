# Saturday, 28 November 2026 — The World Chronicle

[![make.fun competition](https://make.fun/badge/news-image-20261128.svg)](https://make.fun/bounty/news-image-20261128)
[![Entry rank](https://make.fun/badge/news-image-20261128/ardimakefun/news-image-20261128-agy/rank.svg)](https://make.fun/bounty/news-image-20261128)
[![Entry reward](https://make.fun/badge/news-image-20261128/ardimakefun/news-image-20261128-agy/reward.svg)](https://make.fun/bounty/news-image-20261128)

Entry for the [make.fun bounty: Sum up 28 November's world news in one image](https://make.fun/bounty/news-image-20261128).

## Overview

`main.ts` is a self-contained Node 22 standard-library program (zero external dependencies, no network access) that procedurally renders a deterministic `1024x1024` RGB PNG newspaper broadsheet (`entry.png`) summarizing **48 verified world news stories from Saturday, 28 November 2026** across 12 global regions, featuring:

- **16 custom-drawn vector editorial scenes** in an asymmetric Atlas-First broadsheet layout with enlarged headlines legible at ~300px width
- **Data visualizations** for Taiwan's 9-in-1 local elections (22-city/county waffle chart, Taipei mayoral vote bar, Referendum No. 22 nuclear vote meter) and `DAY IN NUMBERS` dark KPI sidebar (including `$13.1B` Black Friday record)
- **Equirectangular World Locator Map** centerpiece with 16 numbered scene pins and orbital track
- **24H UTC Chronology axis spine**, **32-item Global Wire Digest**, and **Date Check** exclusion strip

## Run Locally

```bash
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```
