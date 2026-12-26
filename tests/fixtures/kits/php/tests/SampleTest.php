<?php

declare(strict_types=1);

use PHPUnit\Framework\TestCase;
use Rewa\Fixtures\Sample;

final class SampleTest extends TestCase
{
    public function testSample(): void
    {
        self::assertSame('hello-world', Sample::slug('Hello, World!', null));
        self::assertSame('port-to-a', Sample::slug('Port to Any Language', 9.0));
        self::assertSame(2.0, Sample::median([3.0, 1.0, 2.0]));
        self::assertSame(['to' => 2, 'be' => 2, 'or' => 1, 'not' => 1], Sample::wordCount('to be or not to be'));
        self::assertSame(['start' => 10, 'end' => 20], Sample::parseRange('10-20'));
        self::assertSame([['a', 'b'], ['c']], Sample::chunk(['a', 'b', 'c'], 2.0));
        self::assertSame('AL', Sample::initials('Ada Lovelace'));
        self::assertSame(10, Sample::digitSum(-1234));
    }

    public function testBadRange(): void
    {
        $this->expectExceptionMessage('invalid range: ten');
        Sample::parseRange('ten');
    }

    public function testBackwardRange(): void
    {
        $this->expectExceptionMessage('range ends before it starts: 20 > 10');
        Sample::parseRange('20-10');
    }
}
