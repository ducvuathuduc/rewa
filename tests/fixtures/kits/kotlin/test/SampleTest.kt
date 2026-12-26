import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import rewa.fixtures.*

class SampleTest {
    @Test
    fun sample() {
        assertEquals("hello-world", slug("Hello, World!", null))
        assertEquals("port-to-a", slug("Port to Any Language", 9.0))
        assertEquals(2.0, median(listOf(3.0, 1.0, 2.0)))
        assertEquals(2, wordCount("to be or not to be")["to"])
        assertEquals(Range(10, 20), parseRange("10-20"))
        assertFailsWith<RangeError> { parseRange("20-10") }
        assertFailsWith<IllegalArgumentException> { parseRange("ten") }
        assertEquals(listOf(listOf("a", "b"), listOf("c")), chunk(listOf("a", "b", "c"), 2.0))
        assertEquals("AL", initials("Ada Lovelace"))
        assertEquals(10, digitSum(-1234))
    }
}
