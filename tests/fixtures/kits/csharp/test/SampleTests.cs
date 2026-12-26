using Rewa.Fixtures;
using Xunit;

public class SampleTests
{
    [Fact]
    public void Works()
    {
        Assert.Equal("hello-world", Sample.Slug("Hello, World!", null));
        Assert.Equal("port-to-a", Sample.Slug("Port to Any Language", 9.0));
        Assert.Equal(2.0, Sample.Median([3.0, 1.0, 2.0]));
        Assert.Equal(2, Sample.WordCount("to be or not to be")["to"]);
        Assert.Equal(new Sample.Range(10, 20), Sample.ParseRange("10-20"));
        Assert.Throws<Sample.RangeError>(() => Sample.ParseRange("20-10"));
        Assert.Throws<FormatException>(() => Sample.ParseRange("ten"));
        Assert.Equal([["a", "b"], ["c"]], Sample.Chunk(["a", "b", "c"], 2.0));
        Assert.Equal("AL", Sample.Initials("Ada Lovelace"));
        Assert.Equal(10, Sample.DigitSum(-1234));
    }
}
