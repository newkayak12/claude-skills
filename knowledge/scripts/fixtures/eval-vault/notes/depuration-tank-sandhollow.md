# Sandhollow Depuration Tank

Sandhollow keeps a small stacking system for cockles and the occasional batch of oysters grown in trial trays. Six shallow drawers slide into a cabinet, with water trickling from the top drawer down to the sump.

## Why a stack

Floor space in the hut is tight, and the stack treats a small weekly batch without heating the whole room. Each drawer drains into the one below through a short pipe, so the bottom drawer receives water that has already passed five layers. That is why the bottom drawer is always loaded lightest.

## Filling the sump

Sea water is carried up in lidded drums at high tide and poured through a fine mesh into the sump. Aerate for an hour before the pump starts. Salinity is checked against the chart on the wall, since a summer shower can thin the shallow water at the beach quickly.

## Loading a drawer

Cockles are rinsed in a sieve and spread no deeper than one shell. Oysters are laid cup side down. Broken shells are thrown out. Slide each drawer home until it clicks, or the flow will spill past and leave the lower drawers dry.

## Running a batch

The pump runs continuously for thirty-six hours, with a minimum water temperature of nine degrees kept by the small heater in the sump. A batch is started on Tuesday evening so that it finishes on Thursday morning, ready for the Friday market.

```sh
# Sandhollow stack log commands
stacklog start --batch C --drawers 6 --salinity 30
stacklog temp --batch C --degrees 11
stacklog check --batch C --flow ok
stacklog stop --batch C --released-by hut-lead
```

## During the run

The flow is checked at each drawer, morning and evening. A drawer that runs dry has a blocked pipe; clear it with the flexible brush. The clock restarts if any drawer was dry for more than a few minutes.

## Emptying

Stop the pump, let the drawers drain, and lift them from the top downward. Rinse each batch with clean water, bag and tag. The sump water is poured on to the gravel soakaway behind the hut.

## Cabinet care

After each batch the drawers are scrubbed, the pipes brushed through and the sump emptied and wiped. Once a month the cabinet frame is checked for rust where drips collect. A rusty drawer runner is sanded and painted with food safe paint before the next batch.

## Heater

The sump heater has its own cut out. It is never switched on with an empty sump, and it is unplugged before hands go in the water. If the cut out trips twice, leave it off and take the heater to the fitter.

## Oyster trial

The oysters are counted into and out of each batch individually, because the trial is measuring survival. Losses are written with the drawer number, so a pattern of deaths in the lowest drawers would show.

## Cold weather

When the hut drops below freezing overnight, the sump and pipes are drained and the pump brought indoors to the kitchen shelf. Water left in the pipes splits them. No batch is started until the thermometer in the hut has stayed above five degrees for two days.

## Noise and power

The cabinet plugs into its own socket with a residual current trip. A trip with a wet floor is not reset by hand. Unplug at the board first, dry the area, and find the leak before power returns.

## Release

A batch is released only when the laboratory result from the last monthly sample is on file and clean. Cockles from a batch with no result wait, alive, on damp sacking in the coolest corner, and are returned to the beach if the wait runs past two days.
