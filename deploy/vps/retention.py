"""Reads backup file names (<name>_YYYY-MM-DD_HHMM.<ext>) on stdin, prints the ones to delete.

Kept: the 7 newest files, the newest file of each of the 4 newest ISO weeks, and the newest
file of each of the 3 newest months (owner, 8 Nov 2026: an attendance photo, deleted from HRIS after 90 days,
stays in a backup at most about 6 months). Names that don't match the pattern are never deleted.
Copied from the Core repo (scripts/backup-retention.py); installed as /opt/apps/backup/retention.py.
"""
import re
import sys
from datetime import date

DAILY, WEEKLY, MONTHLY = 7, 4, 3
PATTERN = re.compile(r"_(\d{4})-(\d{2})-(\d{2})_(\d{4})\.[a-z.]+$")


def to_delete(names):
    dated = []
    for name in names:
        m = PATTERN.search(name)
        if m:
            day = date(int(m[1]), int(m[2]), int(m[3]))
            dated.append((day, m[4], name))
    dated.sort(reverse=True)

    keep = {name for _, _, name in dated[:DAILY]}
    weeks, months = [], []
    for day, _, name in dated:
        week, month = day.isocalendar()[:2], (day.year, day.month)
        if week not in weeks and len(weeks) < WEEKLY:
            weeks.append(week)
            keep.add(name)
        if month not in months and len(months) < MONTHLY:
            months.append(month)
            keep.add(name)
    return [name for _, _, name in dated if name not in keep]


if __name__ == "__main__":
    for name in to_delete(line.strip() for line in sys.stdin if line.strip()):
        print(name)
