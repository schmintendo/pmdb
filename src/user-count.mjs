// Regular accounts start at UID 1000 (UID_MIN in /etc/login.defs). On Pulsed Media the
// first customer account is UID 1000 itself, so the threshold is inclusive. System
// accounts sit below it, and nobody (65534) above it is excluded.
export const USER_COUNT_COMMAND = "awk -F: '$3 >= 1000 && $3 != 65534 {n++} END {print n+0}' /etc/passwd";
