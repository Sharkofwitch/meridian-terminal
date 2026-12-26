# Macro fixture provenance

The provider tests use public examples and short CSV extracts. No personal
key or authenticated FRED response is stored here.

- `fred.json`: first four GNPCA observations in the
  [FRED series observations JSON example](https://fred.stlouisfed.org/docs/api/fred/series_observations.html).
  Count adjusted to the excerpt; unused response metadata omitted.
- `releases.json`: first four entries in the
  [FRED release dates JSON example](https://fred.stlouisfed.org/docs/api/fred/release_dates.html)
  for release 82. The example dates exercise the protocol only.
- `ecb.csv`: [ECB deposit facility, 17–19 December 2024](https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?startPeriod=2024-12-17&endPeriod=2024-12-19&format=csvdata&detail=dataonly).
- `treasury.csv`: last three dates of the [2024 US Treasury par yield CSV](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2024/all?type=daily_treasury_yield_curve&field_tdr_date_value=2024&page&_format=csv).
  The published 31 December row supplies the six plotted yields and
  the two final days give a 0.33 pp spread, up 0.02 pp.

`web/tests/macro.spec.ts` uses that curve, [Fed target changes](https://www.federalreserve.gov/monetarypolicy/openmarket.htm),
changes in the [ECB daily series](https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?startPeriod=2020-01-01&endPeriod=2024-12-31&format=csvdata&detail=dataonly)
and [BLS CPI-U 12-month changes](https://www.bls.gov/regions/mid-atlantic/data/consumerpriceindexhistorical_us_table.htm)
from December 2019 through November 2024. The test clock, release
responses, other histories, nulls and failure states are controlled test
inputs. Screenshots identify fixture data. The opt-in `LIVE_FRED` test
uses the running API without browser response overrides.
