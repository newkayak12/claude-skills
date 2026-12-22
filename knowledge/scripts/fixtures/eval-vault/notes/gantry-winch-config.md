# Gantry Winch Configuration

Gantry is the controller that drives the landing winch on the slip. Its settings live in one file on the control box. The copy below is the reference copy. After any change on the box, the reference copy is changed to match, and the duty engineer initials the printout.

```yaml
# gantry reference settings
winch:
  name: slip-landing
  drum_diameter_mm: 320
  rope_diameter_mm: 14
  rope_length_m: 60
drive:
  motor_rating_kw: 4.0
  gear_ratio: 38
  max_line_speed_m_per_min: 12
  creep_speed_m_per_min: 2
  ramp_up_seconds: 4
  ramp_down_seconds: 2
load:
  working_limit_kg: 750
  warning_at_kg: 640
  cut_out_at_kg: 810
  overload_reset: manual
brake:
  type: spring-applied
  release_delay_ms: 350
  test_interval_days: 14
  holding_margin_percent: 50
limits:
  upper_stop_m: 0.8
  lower_stop_m: 41
  slack_rope_detect: true
  slack_rope_pause_ms: 600
cradle:
  sacks_per_lift: 12
  settle_seconds: 5
  tilt_alarm_degrees: 9
operator:
  hold_to_run: true
  two_hand_start: false
  horn_before_move_ms: 1500
  lockout_key_holder: duty engineer
weather:
  stop_above_wind_knots: 22
  reduce_speed_above_wind_knots: 16
  reduced_line_speed_m_per_min: 6
maintenance:
  grease_interval_hours: 40
  rope_inspection_interval_days: 7
  rope_retire_broken_wires: 6
  gearbox_oil_change_hours: 500
logging:
  record_every_lift: true
  keep_days: 365
  export_to: tallybook
faults:
  e01: overload
  e02: slack rope
  e03: brake did not release
  e04: motor hot
  e05: stop switch open
  e06: cradle tilted
  e07: lost wind signal
recovery:
  after_overload: lower fully, remove sacks, turn reset key
  after_slack_rope: inspect drum lay before restarting
  after_motor_hot: wait thirty minutes with cover off
  after_stop_switch: find who pressed it before releasing
  after_tilt: level the cradle and recount the sacks
  after_lost_wind: stop lifting until the mast reports again
display:
  show_load: true
  show_line_speed: true
  show_brake_state: true
  backlight_minutes: 3
  language: plain
signals:
  lamp_ready: green
  lamp_moving: amber
  lamp_fault: red
  horn_pattern_fault: three short
spares:
  brake_pads: 2
  limit_switch: 1
  contactor: 1
  grease_cartridges: 4
  rope_clamps: 6
commissioning:
  proof_load_kg: 900
  proof_load_hold_minutes: 5
  witness: raft lead
```

Do not raise the cut-out figure to get a heavy lift through. Split the load instead. The wind figures here are stricter than the launch rules because a swinging cradle is harder to stop than a boat.
