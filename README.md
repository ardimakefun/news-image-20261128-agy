# Saturday, 28 November 2026 — The World Chronicle

[![make.fun competition](https://make.fun/badge/news-image-20261128.svg)](https://make.fun/bounty/news-image-20261128)
[![Entry rank](https://make.fun/badge/news-image-20261128/ardimakefun/news-image-20261128-agy/rank.svg)](https://make.fun/bounty/news-image-20261128)
[![Entry reward](https://make.fun/badge/news-image-20261128/ardimakefun/news-image-20261128-agy/reward.svg)](https://make.fun/bounty/news-image-20261128)

Entry for the [make.fun bounty: Sum up 28 November's world news in one image](https://make.fun/bounty/news-image-20261128).
*(Note: replace `ardimakefun/news-image-20261128-agy` in the `rank.svg` and `reward.svg` badge URLs with the actual GitHub `<owner>/<repo>` before pushing/submitting.)*

## Overview

`main.ts` is a self-contained Node 22 standard-library program (zero external dependencies, no network access) that procedurally renders a deterministic `1024x1024` RGB PNG newspaper broadsheet (`entry.png`) summarizing **46 verified world news stories from Saturday, 28 November 2026** across 12 global regions, featuring:

- **14 custom-drawn vector editorial scenes** in an asymmetric Atlas-First broadsheet layout
- **Data visualizations** for Taiwan's 9-in-1 local elections (22-city/county waffle chart, Taipei mayoral vote bar, Referendum No. 22 nuclear vote meter) and `DAY IN NUMBERS` dark KPI sidebar
- **Equirectangular World Locator Map** centerpiece with 14 numbered scene pins and orbital track
- **24H UTC Chronology axis spine**, **32-item Global Wire Digest**, and **Date Check** exclusion strip

## Run Locally

```bash
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```
