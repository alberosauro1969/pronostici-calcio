# Football predictions

An app that opens in your browser and analyses upcoming football matches: prediction, latest news, likely absences, official line-ups, bookmaker odds and statistics. It is free, needs no account, and runs only on your computer.

## Start

Double-click **`start.bat`**. The page opens at http://localhost:3477. Keep the black window open while you use the app; close it to stop.

It needs [Node.js](https://nodejs.org) 22 or newer, and nothing else.

## What you get

Matches for the next two weeks (for European cups on a break, the next round) in Serie A, Serie B, Coppa Italia, Supercoppa, Champions League, Europa League, Conference League, Premier League, Championship, FA Cup, League Cup, La Liga, Copa del Rey, Bundesliga, DFB-Pokal, Ligue 1, Coupe de France, Eredivisie and Primeira Liga.

Open a match to see:

- **Prediction:** win/draw/win, score, expected goals, over/under and both teams to score. All are for 90 minutes, without extra time.
- **Why:** the main facts, including how far the odds have moved since they opened.
- **Who might be missing:** official notes for the Premier League. Elsewhere, players who were sent off, are named in injury headlines, or were left out of the last squad. "To check" means exactly that: read the source.
- **Official line-ups**, about an hour before kick-off.
- **News** from the last few days, in the language of the team's country.
- **Statistics**, form and past meetings.

## Choosing the bookmaker

Use the **Odds from** menu at the top.

- **Automatic** averages the live bookmakers available. Recommended.
- **Bet365** and **DraftKings** are live.
- **Bwin, Betfred, BetVictor, Paddy Power, Sky Bet, Betfair Exchange** and the market average come from a file updated about twice a week, so they are often missing or older.
- **Snai** needs a free key, see below.
- **Any other site, such as Sisal or Eurobet:** open a match and type its odds under *Use odds from another site*.

If the bookmaker you chose has no odds for a match, the app says so and uses the automatic ones.

### Snai

snai.it refuses automated visits, so its odds come from [OddsPapi](https://oddspapi.io), whose free plan allows 250 requests a month. Create a key there and save it, alone, in `data/oddspapi-key.txt`; on GitHub, add it as a repository secret named `ODDSPAPI_KEY`. Never put the key in any other file. Odds are refreshed every 4 to 12 hours, for matches in the next five days, to stay within the limit. This was written from OddsPapi's documentation and has not yet been tried with a real key.

## Best picks

For each match the app compares 12 bets (1, X, 2, double chances, over/under, both teams to score) and shows the likeliest one, plus a bolder one. It gives the lowest odds that would make each worth taking and, when Snai's price is known, whether Snai pays that much.

On 4,248 past matches the likeliest picks were given a 76.0% chance and came in 76.2% of the time; the bolder ones 57.9% and 57.5%. Where average odds were available (689 of the likeliest picks), betting on them lost 3.1%. Keeping only picks that team statistics agree with did not do better, so statistics are shown as background.

## How it predicts

Bookmakers' odds react to injuries, line-ups and form within minutes, so the app starts from them. It removes the bookmaker's margin, corrects a small bias against favourites, and works out the chance of every score. If a match has no odds yet, it uses a model built on past results and shots.

This was tested, not assumed:

- Mixing the results model into the odds made predictions worse, so it is shown only as a second opinion.
- In 989 matches, odds moved against teams with missing regulars, and by kick-off the absences added nothing measurable. Adjusting for news again would count it twice.

Accuracy on 2,496 matches in the five big leagues (2025/26 up to 21 December 2026):

| | Correct result | Log loss (lower is better) |
|---|---|---|
| This app | 53.6% | 0.9737 |
| Raw bookmaker odds | 53.6% | 0.9745 |
| Results model alone | 52.2% | 0.9919 |
| League averages only | 44.3% | 1.0712 |

It got over/under 2.5 goals right 58.8% of the time, both teams to score 56.5%, and the exact score 11.5%. Run `node bot.js backtest` to repeat the test.

**This will not make money from betting.** The predictions come from the bookmakers' own odds, and their margin is on top.

The app also keeps its own track record: it saves each prediction before kick-off, while it is running, and checks it afterwards.

## As a website

`node bot.js site` writes the whole app as plain pages into the `site` folder. On GitHub, `.github/workflows/site.yml` does this about every half hour and publishes the result with GitHub Pages, so no computer of yours has to stay on.

1. Put this folder in a **public** GitHub repository, with `main` as its branch, including the `.github` folder.
2. In the repository, open *Settings > Pages* and set *Source* to **GitHub Actions**.
3. Open *Actions > Update website* and choose *Run workflow*. The address appears when it finishes.

Differences from the app: data is as old as the last update, your bookmaker and typed-in odds are remembered per browser, and anyone with the address can see the page.

## Limits

- No tool can know every piece of news. It reads headlines, not whole articles, and can misread one.
- News is fetched when you open a match, and refreshed while it stays open.
- The sources are free public feeds without guarantees. If one stops working, the app says what is missing and carries on with the rest.

## Files

Your settings, typed-in odds and track record are in the `data` folder. Tests: `node --test`.

Sources: ESPN, football-data.co.uk, Google News, Fantasy Premier League.
