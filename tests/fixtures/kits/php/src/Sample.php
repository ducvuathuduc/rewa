<?php

declare(strict_types=1);

namespace Rewa\Fixtures;

final class RangeError extends \RuntimeException
{
}

/** The sample library in PHP; see tests/fixtures/kits/typescript/src/sample.ts. */
final class Sample
{
    public static function slug(string $title, ?float $max = null): string
    {
        $out = '';
        foreach (preg_split('//u', $title, -1, PREG_SPLIT_NO_EMPTY) as $ch) {
            $c = $ch >= 'A' && $ch <= 'Z' && strlen($ch) === 1 ? strtolower($ch) : $ch;
            if (preg_match('/^[a-z0-9]$/D', $c)) {
                $out .= $c;
            } elseif ($out !== '' && !str_ends_with($out, '-')) {
                $out .= '-';
            }
        }
        if ($max !== null && strlen($out) > $max) {
            $out = substr($out, 0, (int) max(0, floor($max)));
        }
        return str_ends_with($out, '-') ? substr($out, 0, -1) : $out;
    }

    /** @param list<float> $values */
    public static function median(array $values): ?float
    {
        $sorted = array_values(array_filter($values, is_finite(...)));
        usort($sorted, fn (float $a, float $b): int => $a <=> $b);
        $n = count($sorted);
        if ($n === 0) {
            return null;
        }
        $mid = intdiv($n, 2);
        return $n % 2 === 1 ? $sorted[$mid] : ($sorted[$mid - 1] + $sorted[$mid]) / 2;
    }

    /** @return array<string, int> */
    public static function wordCount(string $text): array
    {
        $counts = [];
        foreach (explode(' ', $text) as $word) {
            if ($word !== '') {
                $counts[$word] = ($counts[$word] ?? 0) + 1;
            }
        }
        return $counts;
    }

    /** @return array{start: int, end: int} */
    public static function parseRange(string $spec): array
    {
        if (!preg_match('/^([0-9]{1,9})-([0-9]{1,9})$/D', $spec, $m)) {
            throw new \InvalidArgumentException("invalid range: $spec");
        }
        [$start, $end] = [(int) $m[1], (int) $m[2]];
        if ($start > $end) {
            throw new RangeError("range ends before it starts: $start > $end");
        }
        return ['start' => $start, 'end' => $end];
    }

    /** @param list<array{name: string, quantity: float, price: float}> $lines */
    public static function total(array $lines, float $discount = 0.0): float
    {
        $sum = 0.0;
        foreach ($lines as $line) {
            $sum += $line['quantity'] * $line['price'];
        }
        return $sum - $sum * $discount;
    }

    /**
     * @param list<string> $items
     * @return list<list<string>>
     */
    public static function chunk(array $items, float $size): array
    {
        if (!($size >= 1)) {
            throw new RangeError('size must be at least 1');
        }
        return array_chunk($items, (int) min(floor($size), max(1, count($items))));
    }

    /** @param list<float> $items */
    public static function rotate(array &$items): void
    {
        if ($items !== []) {
            $items[] = array_shift($items);
        }
    }

    public static function initials(?string $name): ?string
    {
        if ($name === null) {
            return null;
        }
        $out = '';
        foreach (explode(' ', $name) as $word) {
            if ($word !== '') {
                preg_match('/^./us', $word, $m);
                $out .= $m[0];
            }
        }
        return $out;
    }

    public static function digitSum(int $n): int
    {
        return array_sum(array_map(intval(...), str_split(ltrim((string) $n, '-'))));
    }
}
