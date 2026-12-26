// Piezo drum trainer for the classic Arduino Nano (ATmega328P / 328PB)
// Works with drum_trainer.html. 115200 baud, commands end with a new line.
//
// Trigger piezo -> A1, click piezo -> D2 (through 100-220 ohm).
//
// Commands (number follows the letter, e.g. t100):
//   t threshold   s scan ms      l lockout ms   f fade ms     r fade percent
//   b bpm         n beats/bar    k click Hz     j accent Hz
//   d click ms    q accent ms    a 1 = 1.1 V reference (more sensitive), 0 = 5 V
//   g start       x stop         p print settings
//   e1 / e0       signal level stream on / off
//
// Lines sent:
//   S,version,threshold,scan,lockout,fade,percent,bpm,beats,clickHz,accentHz,clickMs,accentMs,ref,running
//   H,time_us,peak,beat,offset_us    (beat is -1 when the click is off)
//   C,beat                           each click, counted from 0
//   E,level                          highest reading in each 5 ms

#include <EEPROM.h>

const uint8_t VERSION = 1;
const uint8_t PIEZO_PIN = A1;
const uint8_t CLICK_PIN = 2;
const uint32_t LEVEL_US = 5000;

struct Settings {
  uint16_t magic;
  int threshold;
  int scanMs;
  int lockoutMs;
  int fadeMs;
  int fadePercent;
  int bpm;
  int beats;
  int clickHz;
  int accentHz;
  int clickMs;
  int accentMs;
  int ref;
};
const uint16_t MAGIC = 0x4454;
// Threshold 30 and a 2 ms peak window match the tuning sketch that worked on the real piezo
Settings cfg = {MAGIC, 0, 2, 50, 200, 60, 100, 4, 2700, 3000, 30, 60, 0};

// ---------- Click ----------
// Timer1 counts in 4 us ticks and schedules each beat from the last one,
// so loop() and serial printing can't make the tempo drift.
// tone() uses Timer2.

volatile uint32_t lastClickUs = 0;
volatile int32_t beatNo = -1;
volatile uint32_t beatTicks = 150000;
volatile uint32_t ticksLeft = 0;
volatile uint8_t barPos = 0;
bool running = false;
int32_t beatSent = -1;

ISR(TIMER1_COMPA_vect) {
  if (ticksLeft == 0) {
    lastClickUs = micros();
    beatNo++;
    if (barPos == 0) tone(CLICK_PIN, cfg.accentHz, cfg.accentMs);
    else tone(CLICK_PIN, cfg.clickHz, cfg.clickMs);
    if (++barPos >= cfg.beats) barPos = 0;
    ticksLeft = beatTicks;
  }
  // The timer is 16-bit, so cover long beats in steps
  uint16_t step = ticksLeft > 60000 ? 30000 : (uint16_t)ticksLeft;
  OCR1A += step;
  ticksLeft -= step;
}

void stopClick() {
  TIMSK1 &= ~_BV(OCIE1A);
  noTone(CLICK_PIN);
  running = false;
}

void startClick() {
  stopClick();
  noInterrupts();
  beatTicks = 15000000UL / cfg.bpm;
  ticksLeft = 0;  // first click after 4 ms
  barPos = 0;
  beatNo = -1;
  beatSent = -1;
  TCCR1A = 0;
  TCCR1B = _BV(CS11) | _BV(CS10);  // free-running, 16 MHz / 64
  OCR1A = TCNT1 + 1000;
  TIFR1 = _BV(OCF1A);
  TIMSK1 |= _BV(OCIE1A);
  interrupts();
  running = true;
}

void reportClick() {
  noInterrupts();
  int32_t b = beatNo;
  interrupts();
  if (running && b != beatSent) {
    beatSent = b;
    Serial.print(F("C,"));
    Serial.println(b);
  }
}

// ---------- Hits ----------

enum State { IDLE, SCANNING, LOCKED };
State state = IDLE;
uint32_t hitUs = 0;
int peak = 0;
bool fading = false;

void reportHit() {
  int32_t b = -1;
  int32_t off = 0;
  if (running) {
    noInterrupts();
    uint32_t c = lastClickUs;
    b = beatNo;
    interrupts();
    if (b >= 0) {
      // Offset from the nearest click: negative = early, positive = late
      int32_t period = beatTicks * 4;
      off = (int32_t)(hitUs - c);
      if (off > period / 2) {
        off -= period;
        b++;
      }
    }
  }
  Serial.print(F("H,"));
  Serial.print(hitUs);
  Serial.print(',');
  Serial.print(peak);
  Serial.print(',');
  Serial.print(b);
  Serial.print(',');
  Serial.println(off);
}

// After a hit the threshold jumps to a share of that hit's peak, then
// fades back to normal, so ringing and bounce don't count as new hits.
int currentLimit(uint32_t now) {
  if (!fading) return cfg.threshold;
  long since = (now - hitUs) / 1000;
  if (since >= cfg.fadeMs) {
    fading = false;
    return cfg.threshold;
  }
  long fade = (long)peak * cfg.fadePercent / 100 * (cfg.fadeMs - since) / cfg.fadeMs;
  return fade > cfg.threshold ? (int)fade : cfg.threshold;
}

bool levelOn = false;
int levelMax = 0;
uint32_t levelStart = 0;

void pollPiezo() {
  int v = analogRead(PIEZO_PIN);
  uint32_t now = micros();

  switch (state) {
    case IDLE:
      if (v >= currentLimit(now)) {
        hitUs = now;  // timestamp the crossing, not the peak
        peak = v;
        state = SCANNING;
      }
      break;
    case SCANNING:
      if (v > peak) peak = v;
      if (now - hitUs >= cfg.scanMs * 1000UL) {
        fading = true;
        state = LOCKED;
        reportHit();
      }
      break;
    case LOCKED:
      if (now - hitUs >= cfg.lockoutMs * 1000UL) state = IDLE;
      break;
  }

  if (levelOn) {
    if (v > levelMax) levelMax = v;
    if (now - levelStart >= LEVEL_US) {
      levelStart += LEVEL_US;
      Serial.print(F("E,"));
      Serial.println(levelMax);
      levelMax = 0;
    }
  }
}

// ---------- Settings and commands ----------

void applyReference() {
  analogReference(cfg.ref ? INTERNAL : DEFAULT);
  // The reference needs a moment to settle after a change
  for (uint8_t i = 0; i < 50; i++) analogRead(PIEZO_PIN);
  state = IDLE;
  fading = false;
}

void printSettings() {
  Serial.print(F("S,"));
  Serial.print(VERSION);
  const int *v = &cfg.threshold;
  for (uint8_t i = 0; i < 12; i++) {
    Serial.print(',');
    Serial.print(v[i]);
  }
  Serial.print(',');
  Serial.println(running ? 1 : 0);
}

void setValue(int &target, long v, int lo, int hi) {
  int next = (int)constrain(v, (long)lo, (long)hi);
  if (next != target) {
    noInterrupts();
    target = next;
    interrupts();
    EEPROM.put(0, cfg);
  }
  printSettings();
}

void handleCommand(const char *s) {
  long v = atol(s + 1);
  switch (s[0]) {
    case 't': setValue(cfg.threshold, v, 1, 1023); break;
    case 's': setValue(cfg.scanMs, v, 1, 20); break;
    case 'l': setValue(cfg.lockoutMs, v, 5, 500); break;
    case 'f': setValue(cfg.fadeMs, v, 0, 1000); break;
    case 'r': setValue(cfg.fadePercent, v, 0, 100); break;
    case 'b':
      setValue(cfg.bpm, v, 30, 300);
      if (running) startClick();
      break;
    case 'n': setValue(cfg.beats, v, 1, 12); break;
    case 'k':
      setValue(cfg.clickHz, v, 500, 6000);
      if (!running) tone(CLICK_PIN, cfg.clickHz, cfg.clickMs);
      break;
    case 'j':
      setValue(cfg.accentHz, v, 500, 6000);
      if (!running) tone(CLICK_PIN, cfg.accentHz, cfg.accentMs);
      break;
    case 'd': setValue(cfg.clickMs, v, 2, 100); break;
    case 'q': setValue(cfg.accentMs, v, 2, 100); break;
    case 'a':
      setValue(cfg.ref, v, 0, 1);
      applyReference();
      break;
    case 'g':
      startClick();
      printSettings();
      break;
    case 'x':
      stopClick();
      printSettings();
      break;
    case 'e':
      levelOn = v != 0;
      levelMax = 0;
      levelStart = micros();
      break;
    default: printSettings();
  }
}

void pollSerial() {
  static char buf[12];
  static uint8_t len = 0;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (len) {
        buf[len] = 0;
        len = 0;
        handleCommand(buf);
      }
    } else if (len < sizeof(buf) - 1) {
      buf[len++] = c;
    }
  }
}

// ---------- Setup / loop ----------

void setup() {
  Serial.begin(115200);
  pinMode(CLICK_PIN, OUTPUT);

  Settings saved;
  EEPROM.get(0, saved);
  if (saved.magic == MAGIC) cfg = saved;

  applyReference();
  printSettings();
}

void loop() {
  pollSerial();
  pollPiezo();
  reportClick();
}
