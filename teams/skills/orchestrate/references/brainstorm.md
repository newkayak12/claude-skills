# Brainstorm first (optional)

Shared by `develop` and `plan`.

Before `tm_open` the user is in this session and the daemon's runs will not have them - this is the
one moment a question is certain to reach a person. Offer a short brainstorm; if they skip it
("그냥 돌려", "skip"), go straight to `tm_open` and the engine brainstorms from the request on its own
(its `brainstorm` node - the report then leads with "Decided by the engine itself").

1. Read the project first - README, the tree, the files the request names. Never ask what the tree answers.
2. Ask one question at a time, and only what the user alone can answer: what they want, what to
   leave out, A or B. A fact a source can settle is PLAN's `investigate` job, not a question.
3. Offer options with your recommendation on each ("추천: B - 이유").
4. Pass what was settled as `decisions: [{question, chose, because?}]` to `tm_open`. Every package
   reads them as rules and none is asked again; passing `decisions` (even `[]`) skips the engine's
   own brainstorm node.
