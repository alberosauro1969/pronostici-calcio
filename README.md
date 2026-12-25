# Football predictions

An app that opens in your browser and analyses upcoming football matches: prediction, latest news, likely absences, official line-ups, bookmaker odds and statistics. It is free, needs no account, and runs only on your computer.

## Start

Double-click **`start.bat`**. The page opens at http://localhost:3477. Keep the black window open while you use the app; close it to stop.

It needs [Node.js](https://nodejs.org) 22 or newer, and nothing else.

## What you get

Matches for the next two weeks (during a long break of the European cups, the Bundesliga or the Coppa Italia, their next round) in Serie A, Serie B, Coppa Italia, Supercoppa, Champions League, Europa League, Conference League, Premier League, FA Cup, League Cup, La Liga, Copa del Rey, Bundesliga, DFB-Pokal, Ligue 1, Coupe de France and Eredivisie.

Pick a day, a competition or a team in the list, then open a match. Its page has five parts: Summary, Analysis, News, Stats and Odds. They contain:

- **Team analysis:** the two teams compared without any odds: results, attack, defence, chances, home and away, corners, discipline, form, rest, missing players and past meetings, with a short conclusion and its own percentages.
- **Expected shots and corners:** shots, shots on target and corners for each team and the match, with the usual range. On 10,309 past matches the team expected to have more did so 70% of the time for shots, 69% for shots on target and 65% for corners; match totals were barely better than the league average.
- **Prediction:** win/draw/win, score, expected goals, over/under and both teams to score. All are for 90 minutes, without extra time. It also says how far the odds have moved since they opened.
- **Who might be missing:** official notes for the Premier League. Elsewhere, players who were sent off, are named in injury headlines, or were left out of the last squad. "To check" means exactly that: read the source.
- **Official line-ups**, about an hour before kick-off.
- **News** from the last few days, in the language of the team's country.
- **Statistics**, form and past meetings.

## Choosing the bookmaker

Use the **Odds from** menu at the top.

- **Both** averages Bet365 and DraftKings, the two bookmakers that are always listed. Recommended.
- **Bet365** or **DraftKings** uses only that one. A few matches have only one of them.
- **Any other site, such as Sisal or Eurobet:** open a match and type its odds under *Use odds from another site*.

If the bookmaker you chose has no odds for a match, the app says so and uses the other.

### Snai (optional)

snai.it refuses automated visits, so its odds come from [OddsPapi](https://oddspapi.io), whose free plan allows 250 requests a month. Create a key there and save it, alone, in `data/oddspapi-key.txt`; on GitHub, add it as a repository secret named `ODDSPAPI_KEY`. Never put the key in any other file. Odds are refreshed every 4 to 12 hours, for matches in the next five days, to stay within the limit. This was written from OddsPapi's documentation and has not yet been tried with a real key.

## Best picks and Risky

For every match in the next days the app compares every price from Bet365 and DraftKings: result, double chance, goals, both teams to score, each team's goals and, when published, bets on single players (shots, shots on target, goals, assists, fouls, saves, cards). It works out the chance of each bet, multiplies it by the price, and picks the best value, one bet per match. Each match bet also shows the chance the team analysis gives it on its own. The picks are listed by date and time.

- **Best bet of this match:** every match with odds shows its own best-value bet at 1.30 to 1.60, or the best match bet from 1.20 to 2.00 if there is none.
- **Best picks:** the strongest bets across all matches, at odds from 1.30 to 1.60.
- **Risky:** odds from 2.00 to 3.50.

Player bets are only for regular starters, using their team's last five matches. Players reported as doubtful, or not in the official line-up, are left out when the app knows about it.

Tested at real opening prices on 735 matches of the five big leagues (August to December 2026):

| | Came in | Return |
|---|---|---|
| Any match bet at 1.30-1.60 | 65% | -7% |
| **Best-value match bet at 1.30-1.60** | 69% | -0.2% (±5) |
| Any player bet at 1.30-1.60 | 44% | -37% |
| Best-value player bet at 1.30-1.60 | 64% | -8% (±8) |
| Best-value match bet at 2.00-3.50 | 39% | -5% (±9) |

Player figures are from matches after 8 November, which were not used to build the player model. Above 3.50 even the best-value player bets lost about half the money, so they are left out. Team goals could not be tested at real prices; their chances were checked on 4,248 past results. Every bet shown is recorded and scored after the match, and the result appears at the bottom of the page.

## Live

Scores, goalscorers and red cards of today's matches, refreshed every 30 seconds from ESPN, directly in your browser. *Show percentages* adds the prediction from before kick-off.

## How it predicts

Bookmakers' odds react to injuries, line-ups and form within minutes, so the app starts from them. It removes the bookmaker's margin (more from outsiders, where bookmakers take more) and works out the chance of every score, corrected for how often each score really happens. If a match has no odds yet, it uses the team analysis.

This was tested, not assumed:

- The team analysis was built by trying about twenty aspects of each team on seasons 2019/20 to 2024/25. Goals and shots on target, total shots, and points per match carry nearly all the information. Form, rest, past meetings, cards and corners added almost nothing once those are known, so the page shows them but does not count them.
- It is clearly better than the simpler results model it replaced (log loss 0.9863 against 0.9919 below; 47.0% of results right against 45.4% on 3,071 matches of Serie B, the Championship and the Eredivisie, which were not used to build it).
- Mixing it into the odds still made predictions and bets worse, on 9,651 matches. So the final percentages and the choice of bets come from the odds, and the analysis stands next to them as an independent opinion.
- Some scores happen more often than expected goals suggest (2-2, 1-2, 2-1, 1-1) and some less (0-0, 3-0, 2-0). Corrections measured on 19,883 matches up to 2024/25 made the chances of scores, team goals and both teams to score more accurate on 4,769 later matches (log loss of the exact score 2.8811 against 2.8870), and on score chances in each of the eight seasons tested. They do not change who is the favourite.
- The score shown always agrees with the predicted result. Showing the likeliest score of all would be right more often (13.8% against 11.4%), but it would be a draw in 64% of matches.
- The best group of scores is the likeliest of the groups that betting sites sell as one bet. On 2,385 recent matches it came in 41% of the time (the app expected 39%). The price it needs is shown because bookmakers usually pay less than that.
- In 989 matches, odds moved against teams with missing regulars, and by kick-off the absences added nothing measurable. Adjusting for news again would count it twice.

Accuracy on 2,496 matches in the five big leagues (2025/26 up to 21 December 2026):

| | Correct result | Log loss (lower is better) |
|---|---|---|
| This app | 53.6% | 0.9737 |
| Raw bookmaker odds | 53.6% | 0.9745 |
| Team analysis alone | 52.6% | 0.9863 |
| League averages only | 44.3% | 1.0712 |

It got over/under 2.5 goals right 59.0% of the time, both teams to score 57.0%, and the exact score 11.6%. Run `node bot.js backtest` to repeat the test.

**This will not make money from betting.** The predictions come from the bookmakers' own odds, and their margin is on top.

The app also keeps its own track record: it saves each prediction before kick-off, while it is running, and checks it afterwards.

## As a website

`node bot.js site` writes the whole app as plain pages into the `site` folder. On GitHub, `.github/workflows/site.yml` does this about every half hour and publishes the result with GitHub Pages, so no computer of yours has to stay on.

New code is published only if every test passes, and each update is checked for missing matches, impossible percentages and odds outside their range. If something is wrong nothing is published: the last good version stays online, and GitHub reports the failed run.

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
