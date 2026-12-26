package rewa.fixtures

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** The sample library in Kotlin; see tests/fixtures/kits/typescript/src/sample.ts. */
data class Line(val name: String, val quantity: Double, val price: Double)

data class Range(val start: Long, val end: Long)

class RangeError(message: String) : RuntimeException(message)

fun slug(title: String, max: Double? = null): String {
    val out = StringBuilder()
    for (ch in title) {
        val c = if (ch in 'A'..'Z') ch + 32 else ch
        if (c in 'a'..'z' || c in '0'..'9') out.append(c)
        else if (out.isNotEmpty() && !out.endsWith("-")) out.append('-')
    }
    if (max != null && out.length > max) out.setLength(max(0.0, floor(max)).toInt())
    return out.removeSuffix("-").toString()
}

fun median(values: List<Double>): Double? {
    // Not sorted(): it orders -0.0 before 0.0.
    val sorted = values.filter { it.isFinite() }.sortedWith { a, b -> if (a < b) -1 else if (a > b) 1 else 0 }
    if (sorted.isEmpty()) return null
    val mid = sorted.size / 2
    return if (sorted.size % 2 == 1) sorted[mid] else (sorted[mid - 1] + sorted[mid]) / 2
}

fun wordCount(text: String): Map<String, Int> = text.split(" ").filter { it != "" }.groupingBy { it }.eachCount()

private val RANGE = Regex("([0-9]{1,9})-([0-9]{1,9})")

fun parseRange(spec: String): Range {
    val m = RANGE.matchEntire(spec) ?: throw IllegalArgumentException("invalid range: $spec")
    val (start, end) = m.destructured.toList().map { it.toLong() }
    if (start > end) throw RangeError("range ends before it starts: $start > $end")
    return Range(start, end)
}

fun total(lines: List<Line>, discount: Double? = null): Double {
    var sum = 0.0
    for (line in lines) sum += line.quantity * line.price
    return sum - sum * (discount ?: 0.0)
}

fun chunk(items: List<String>, size: Double): List<List<String>> {
    if (!(size >= 1)) throw RangeError("size must be at least 1")
    return items.chunked(min(floor(size), Int.MAX_VALUE.toDouble()).toInt())
}

fun rotate(items: MutableList<Double>) {
    if (items.isNotEmpty()) items.add(items.removeAt(0))
}

fun initials(name: String?): String? =
    name?.split(" ")?.filter { it != "" }?.joinToString("") { String(Character.toChars(it.codePointAt(0))) }

fun digitSum(n: Long): Long = n.toString().filter { it != '-' }.sumOf { (it - '0').toLong() }
