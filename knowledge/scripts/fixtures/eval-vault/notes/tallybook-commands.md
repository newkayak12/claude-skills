# Tallybook Terminal Commands

Tallybook is the harvest and duty ledger. Most people use the screen in the slip hut. The terminal commands below are for corrections and reports that the screen does not offer. Run them on the hut machine only.

```sh
# list today's entries for one raft
tallybook list --raft 7 --day today

# add a count taken from a sample line
tallybook count add --raft 7 --line 3 --per-span 46

# strike a wrong entry; the old line stays visible, crossed out
tallybook strike --entry 2291 --reason "wrong raft"

# move a lot to another raft after a tag mix-up
tallybook lot reassign --lot M-0412 --raft 5 --witness harvest-lead

# print the week's harvest summary for the committee
tallybook report harvest --week current --format text

# close a season; refuses while any lot is still open
tallybook season close --confirm
```

Never edit the ledger file by hand. A struck entry keeps its history, which an edited file does not. If a command refuses, read what it says before adding any flag.
