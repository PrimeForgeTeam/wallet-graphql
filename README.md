Wallet
======

GraphQL API of a wallet: NestJS, Prisma, PostgreSQL, Docker. Two replicas of
the app run behind nginx; balances, holds and monthly stats are computed from
the ledger in PostgreSQL. Design decisions: [`DECISIONS.md`](DECISIONS.md).


## Getting started

```bash
make up                    # docker compose up: database, migration job, 2 app replicas, nginx
make up background=yes     # the same, detached
make test                  # e2e tests against the running stack (Node.js 24 on the host)
make down                  # stop and remove containers and volumes
```

Without `make`: `docker compose up --build`.

The API is at <http://localhost:3000/graphql> (a GraphQL UI opens there in a
browser; set `GRAPHQL_UI=false` to turn it off). Health check:
<http://localhost:3000/health>.

`make up` starts from an empty database every time (`make down` runs first),
so the results below are reproducible.


## API

```graphql
type Query {
  user(name: String!): User            # exact, case-sensitive name
}

type User { id: Int!  name: String!  accounts: [Account!]!  monthlyStats: [MonthlyStat!]! }

type Account {
  id: Int!
  currency: String!
  balance: Money!                      # completed incoming - completed outgoing
  available: Money!                    # balance - open outgoing holds
  transactions(limit: Int = 50): [AccountTransaction!]!   # newest first, signed
}

type MonthlyStat { month: String!  currency: String!  income: Money!  expense: Money!  count: Int! }

type Mutation {
  deposit(accountId: Int!, amount: Money!, idempotencyKey: String): TransactionReceipt!
  withdraw(accountId: Int!, amount: Money!, idempotencyKey: String): TransactionReceipt!
  transfer(fromAccountId: Int!, toAccountId: Int!, amount: Money!, idempotencyKey: String): TransactionReceipt!
}
```

`Money` is a decimal string with two digits after the point, e.g. `"12.34"`.
Errors carry `extensions.code`: `BAD_USER_INPUT`, `NOT_FOUND`,
`INSUFFICIENT_FUNDS`, `CURRENCY_MISMATCH`, `IDEMPOTENCY_CONFLICT`.

```bash
curl -s localhost:3000/graphql -H 'content-type: application/json' -d '{"query":
  "mutation { transfer(fromAccountId: 101, toAccountId: 201, amount: \"10.00\", idempotencyKey: \"order-42-payment\") { id amount from { balance available } to { balance } } }"}'
```


## Query.user for Alice, Bob and Charlie

Run against a fresh `make up`. The query (without `transactions`, see
`DECISIONS.md` → "Nested data in GraphQL"):

```graphql
query ($name: String!) {
  user(name: $name) {
    name
    accounts {
      currency
      balance
      available
    }
    monthlyStats {
      month
      currency
      income
      expense
      count
    }
  }
}
```

### Alice

```json
{
  "data": {
    "user": {
      "name": "Alice",
      "accounts": [
        {
          "currency": "USD",
          "balance": "5723.68",
          "available": "5423.68"
        },
        {
          "currency": "USD",
          "balance": "501.23",
          "available": "301.23"
        },
        {
          "currency": "EUR",
          "balance": "972.62",
          "available": "972.62"
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00"
        }
      ],
      "monthlyStats": [
        {
          "month": "2025-12",
          "currency": "USD",
          "income": "2500.10",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-01",
          "currency": "USD",
          "income": "2500.40",
          "expense": "215.66",
          "count": 7
        },
        {
          "month": "2026-02",
          "currency": "EUR",
          "income": "1012.00",
          "expense": "59.97",
          "count": 4
        },
        {
          "month": "2026-02",
          "currency": "USD",
          "income": "76.78",
          "expense": "1062.34",
          "count": 10
        },
        {
          "month": "2026-03",
          "currency": "EUR",
          "income": "0.70",
          "expense": "-19.89",
          "count": 3
        },
        {
          "month": "2026-03",
          "currency": "USD",
          "income": "2500.10",
          "expense": "64.50",
          "count": 2
        },
        {
          "month": "2026-12",
          "currency": "USD",
          "income": "0.00",
          "expense": "9.97",
          "count": 1
        }
      ]
    }
  }
}
```

### Bob

```json
{
  "data": {
    "user": {
      "name": "Bob",
      "accounts": [
        {
          "currency": "USD",
          "balance": "620.57",
          "available": "560.57"
        },
        {
          "currency": "EUR",
          "balance": "309.40",
          "available": "309.40"
        },
        {
          "currency": "EUR",
          "balance": "150.00",
          "available": "116.67"
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-01",
          "currency": "USD",
          "income": "1800.00",
          "expense": "250.00",
          "count": 2
        },
        {
          "month": "2026-02",
          "currency": "EUR",
          "income": "460.00",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-02",
          "currency": "USD",
          "income": "125.00",
          "expense": "575.25",
          "count": 3
        },
        {
          "month": "2026-03",
          "currency": "EUR",
          "income": "0.10",
          "expense": "0.70",
          "count": 2
        },
        {
          "month": "2026-03",
          "currency": "USD",
          "income": "10.00",
          "expense": "489.18",
          "count": 6
        },
        {
          "month": "2026-04",
          "currency": "USD",
          "income": "0.00",
          "expense": "0.00",
          "count": 2
        }
      ]
    }
  }
}
```

### Charlie

```json
{
  "data": {
    "user": {
      "name": "Charlie",
      "accounts": [
        {
          "currency": "USD",
          "balance": "1047.23",
          "available": "1047.23"
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00"
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-01",
          "currency": "USD",
          "income": "1250.00",
          "expense": "77.77",
          "count": 3
        },
        {
          "month": "2026-02",
          "currency": "USD",
          "income": "0.00",
          "expense": "245.00",
          "count": 2
        },
        {
          "month": "2026-03",
          "currency": "USD",
          "income": "0.00",
          "expense": "-120.00",
          "count": 1
        }
      ]
    }
  }
}
```
