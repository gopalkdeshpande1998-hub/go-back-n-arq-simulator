"""Go-Back-N ARQ protocol in Python.

A port of the protocol logic in src/gbnEngine.js: sender, receiver, timer,
cumulative ACKs, and loss on the channel. Time is simulated in milliseconds.
"""
import heapq
import random

START_TIME = 1000          # ms, first event at 00:00:01.000
TRANSMISSION_DELAY = 800   # ms, sender -> receiver
ACK_DELAY = 600            # ms, receiver -> sender
TIMEOUT = 2000             # ms, must be longer than the round trip (800 + 600)
SEND_INTERVAL = 200        # ms, minimum spacing between transmissions
MAX_TIME = 180000          # ms, give up after this much simulated time


class GBN:
    def __init__(self, total_packets, m=2, window=3,
                 data_loss=(), data_loss_percent=0,
                 ack_loss=(), ack_loss_percent=0, seed=42):
        self.total = total_packets
        self.M = 1 << m                    # wire sequence numbers: 0 .. M-1
        self.N = window                    # sender window size
        self.data_loss = set(data_loss)    # packets lost on their first transmission
        self.data_loss_percent = data_loss_percent
        self.ack_loss = set(ack_loss)      # R_n values whose first ACK is lost
        self.ack_loss_percent = ack_loss_percent
        self.ack_lost_once = set()
        self.rng = random.Random(seed)     # seeded, so runs are reproducible

        self.clock = START_TIME
        self.queue = []                    # heap of (time, order, event, data)
        self.order = 0

        # sender state
        self.base = 0                      # S_f: oldest unacknowledged packet
        self.next_seq = 0                  # S_n: next new packet to send
        self.timer_id = 0
        self.timer_active = False
        self.retrans = []                  # packets queued for resend after a timeout
        self.send_scheduled = False
        self.last_send = float('-inf')

        # receiver state
        self.expected = 0                  # R_n (absolute count)
        self.delivered_from = [None] * self.total  # which packet filled each position
        self.delivered_flag = [False] * self.total

        self.stats = dict(sent=0, retransmissions=0, received=0, discarded=0,
                          lost=0, acks_lost=0, timeouts=0, wrong_accepts=0)
        self.log = []
        self.finished = self.total == 0
        self.aborted = False

        if self.total:
            self.schedule_send()

    # ---------- helpers ----------
    def wire(self, seq):
        """Sequence number as it appears on the wire (wraps modulo 2^m)."""
        return seq % self.M

    def schedule(self, time, event, **data):
        heapq.heappush(self.queue, (time, self.order, event, data))
        self.order += 1

    def note(self, text):
        self.log.append((self.clock, text))

    def can_send_new(self):
        return self.next_seq < self.total and self.next_seq - self.base < self.N

    def schedule_send(self):
        if self.send_scheduled:
            return
        self.send_scheduled = True
        self.schedule(max(self.clock, self.last_send + SEND_INTERVAL), 'SEND')

    # ---------- loss on the channel ----------
    def data_lost(self, seq, is_retrans):
        if self.data_loss_percent:
            return self.rng.random() * 100 < min(90, self.data_loss_percent)
        return (not is_retrans) and seq in self.data_loss

    def ack_lost(self, n):
        if self.ack_loss_percent:
            return self.rng.random() * 100 < min(90, self.ack_loss_percent)
        if n in self.ack_loss and n not in self.ack_lost_once:
            self.ack_lost_once.add(n)      # only the first ACK with this value is lost
            return True
        return False

    # ---------- timer ----------
    def start_timer(self):
        self.timer_id += 1
        self.timer_active = True
        self.schedule(self.clock + TIMEOUT, 'TIMEOUT', id=self.timer_id)

    def cancel_timer(self):
        self.timer_id += 1                 # makes any pending TIMEOUT event stale
        self.timer_active = False

    # ---------- sender ----------
    def handle_send(self):
        self.send_scheduled = False
        self.retrans = [s for s in self.retrans if s >= self.base]

        seq, is_retrans = -1, False
        if self.retrans:
            seq, is_retrans = self.retrans.pop(0), True
        elif self.can_send_new():
            seq = self.next_seq
            self.next_seq += 1
            if not self.timer_active:
                self.start_timer()         # one timer, for the oldest outstanding packet
        if seq < 0:
            return

        self.transmit(seq, is_retrans)
        self.last_send = self.clock
        if self.retrans or self.can_send_new():
            self.schedule_send()

    def transmit(self, seq, is_retrans):
        self.stats['sent'] += 1
        if is_retrans:
            self.stats['retransmissions'] += 1
        w = self.wire(seq)
        if self.data_lost(seq, is_retrans):
            self.schedule(self.clock + TRANSMISSION_DELAY / 2, 'LOSS', wire=w)
        else:
            self.schedule(self.clock + TRANSMISSION_DELAY, 'ARRIVE', seq=seq, wire=w)
        self.note(f"{'RETRANSMIT' if is_retrans else 'SEND'} packet {w}")

    def handle_ack_arrive(self, w):
        # The sender sees only the wire number w. It is cumulative: it acknowledges
        # every outstanding packet before w. delta counts those packets.
        outstanding = self.next_seq - self.base
        delta = (w - self.wire(self.base) + self.M) % self.M

        if 0 < delta <= outstanding:
            self.base += delta
            self.note(f"ACK {w}: window slides, S_f = {self.wire(self.base)}")
            if self.base >= self.total:
                self.finished = True
                self.cancel_timer()
                self.schedule(self.clock, 'DONE')
            elif self.base < self.next_seq:
                self.start_timer()         # restart for the new oldest outstanding packet
            else:
                self.cancel_timer()        # nothing outstanding
            if self.can_send_new():
                self.schedule_send()
        else:
            self.note(f"duplicate ACK {w} ignored")

    def handle_timeout(self, timer_id):
        if not self.timer_active or timer_id != self.timer_id:
            return                         # stale timer
        if self.base >= self.next_seq:
            self.cancel_timer()
            return
        self.stats['timeouts'] += 1
        self.note(f"TIMEOUT: go back, resend packets "
                  f"{self.wire(self.base)}..{self.wire(self.next_seq - 1)}")
        self.retrans = list(range(self.base, self.next_seq))  # Go-Back-N: resend all
        self.start_timer()
        self.schedule_send()

    # ---------- receiver ----------
    def handle_arrive(self, seq, w):
        if w == self.wire(self.expected):
            # The receiver compares only wire numbers, so an old copy with the
            # same number is accepted too. stale = True means that happened.
            stale = seq != self.expected
            if self.expected < self.total:
                self.delivered_from[self.expected] = seq
            self.delivered_flag[seq] = True
            self.expected += 1
            self.schedule(self.clock, 'ACK_SEND', n=self.expected)
            if stale:
                self.stats['wrong_accepts'] += 1
                self.note(f"WRONG ACCEPT: old packet {seq} taken as new data (wire {w})")
            else:
                self.stats['received'] += 1
                self.note(f"accepted packet {w}")
        else:
            # Go-Back-N receiver (window 1): anything that is not R_n is discarded
            self.stats['discarded'] += 1
            self.schedule(self.clock, 'ACK_SEND', n=self.expected)
            self.note(f"discarded packet {w}")

    def handle_ack_send(self, n):
        w = self.wire(n)                   # ACK carries R_n: "next expected is n"
        if self.ack_lost(n):
            self.schedule(self.clock + ACK_DELAY / 2, 'ACK_LOST', w=w)
        else:
            self.schedule(self.clock + ACK_DELAY, 'ACK_ARRIVE', w=w)

    # ---------- event loop ----------
    def step(self):
        time, _, event, data = heapq.heappop(self.queue)
        if time > START_TIME + MAX_TIME:
            self.queue.clear()
            self.aborted = self.finished = True
            return
        self.clock = max(self.clock, time)

        if event == 'SEND':
            self.handle_send()
        elif event == 'ARRIVE':
            self.handle_arrive(data['seq'], data['wire'])
        elif event == 'LOSS':
            self.stats['lost'] += 1
            self.note(f"packet {data['wire']} lost in the channel")
        elif event == 'ACK_SEND':
            self.handle_ack_send(data['n'])
        elif event == 'ACK_ARRIVE':
            self.handle_ack_arrive(data['w'])
        elif event == 'ACK_LOST':
            self.stats['acks_lost'] += 1
            self.note(f"ACK {data['w']} lost in the channel")
        elif event == 'TIMEOUT':
            self.handle_timeout(data['id'])
        elif event == 'DONE':
            self.queue.clear()             # transfer complete: ignore stale copies
            self.note("all packets acknowledged, transfer complete")

    def run(self):
        while self.queue:
            self.step()
        return self.stats

    def intact(self):
        """True if the receiver rebuilt every packet in the right position."""
        return all(self.delivered_from[i] == i for i in range(self.total))


def demo():
    cases = [
        ("Case A: N = 3 (safe), packet 1 lost", dict(window=3, data_loss=(1,))),
        ("Case B: N = 4 (ambiguous), ACKs 1..4 lost", dict(window=4, ack_loss=(1, 2, 3, 4))),
    ]
    for title, opts in cases:
        sim = GBN(total_packets=5, m=2, **opts)
        stats = sim.run()
        print(title)
        print("  stats:", stats)
        print("  file rebuilt correctly:", sim.intact())
        print()


if __name__ == '__main__':
    demo()
