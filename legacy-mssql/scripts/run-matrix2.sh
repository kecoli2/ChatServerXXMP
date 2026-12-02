#!/usr/bin/env bash
cd "$(dirname "$0")/.."
PLAIN=Latin1_General_100_CI_AS
{
  bash scripts/try-variant.sh orig-ms  ms      's/ZZZ/ZZZ/' $PLAIN
  bash scripts/try-variant.sh text-ms  ms      's/\[ntext\]/[text]/g;s/\[varchar\](max)/[text]/g' $PLAIN
  echo "##### BITTI"
} > .variants-report2.txt 2>&1
