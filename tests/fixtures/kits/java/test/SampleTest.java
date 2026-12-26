import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.List;
import org.junit.jupiter.api.Test;

class SampleTest {
  @Test
  void sample() {
    assertEquals("hello-world", Sample.slug("Hello, World!", null));
    assertEquals("port-to-a", Sample.slug("Port to Any Language", 9.0));
    assertEquals(2.0, Sample.median(List.of(3.0, 1.0, 2.0)));
    assertEquals(2, Sample.wordCount("to be or not to be").get("to"));
    assertEquals(new Sample.Range(10, 20), Sample.parseRange("10-20"));
    assertThrows(Sample.RangeError.class, () -> Sample.parseRange("20-10"));
    assertThrows(IllegalArgumentException.class, () -> Sample.parseRange("ten"));
    assertEquals(List.of(List.of("a", "b"), List.of("c")), Sample.chunk(List.of("a", "b", "c"), 2));
    assertEquals("AL", Sample.initials("Ada Lovelace"));
    assertEquals(10, Sample.digitSum(-1234));
  }
}
