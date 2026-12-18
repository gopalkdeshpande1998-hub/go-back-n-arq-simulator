def go_back_n(total, window, lost=()):
    """Send `total` packets with Go-Back-N; each packet in `lost` is lost once."""
    lost = set(lost)
    base = 0        # S_f : oldest packet not yet acknowledged
    next_seq = 0    # S_n : next new packet to send
    expected = 0    # R_n : next packet the receiver is waiting for
    sent = 0

    while base < total:
        # Sender: transmit new packets while the window has room
        while next_seq < min(base + window, total):
            print(f"  send packet {next_seq}")
            next_seq += 1
            sent += 1
        # Channel and receiver (window size 1): accept only the packet R_n
        for seq in range(base, next_seq):
            if seq in lost:
                lost.discard(seq)
                print(f"  packet {seq} LOST in the channel")
            elif seq == expected:
                expected += 1
                print(f"  receiver accepts packet {seq}")
            else:
                print(f"  receiver discards packet {seq} (expected {expected})")
        # Cumulative ACK carries R_n: the window slides up to R_n
        print(f"  ACK {expected} -> window slides, S_f = {expected}")
        base = expected
        if base < next_seq:   # something is missing: timeout, go back
            print(f"  TIMEOUT -> go back and resend from packet {base}")
            next_seq = base
    return sent


if __name__ == "__main__":
    total_sent = go_back_n(total=5, window=3, lost=[1])
    print(f"Done: 5 packets delivered using {total_sent} transmissions")
