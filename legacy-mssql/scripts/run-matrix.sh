#!/usr/bin/env bash
cd "$(dirname "$0")/.."
UTF8=Latin1_General_100_CI_AS_SC_UTF8
{
  bash scripts/try-variant.sh orig-ms        ms      's/ZZZ/ZZZ/' $UTF8
  bash scripts/try-variant.sh text-ms        ms      's/\[ntext\]/[text]/g;s/\[varchar\](max)/[text]/g' $UTF8
  bash scripts/try-variant.sh nvmax-ms       ms      's/\[ntext\]/[nvarchar](max)/g;s/\[text\]/[nvarchar](max)/g;s/\[varchar\](max)/[nvarchar](max)/g' $UTF8
  bash scripts/try-variant.sh nvmax-freetds  freetds 's/\[ntext\]/[nvarchar](max)/g;s/\[text\]/[nvarchar](max)/g;s/\[varchar\](max)/[nvarchar](max)/g' $UTF8
  echo "##### BITTI"
} > .variants-report.txt 2>&1
