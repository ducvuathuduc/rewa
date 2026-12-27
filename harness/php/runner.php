<?php

// REWA runner for PHP: lists the functions and public methods of a program and
// calls them on Case lines. The protocol is described in
// src/adapters/lang/kit.ts and src/engine/harness-protocol.ts.
//
//   php runner.php <root> <files.json> list|run
//
// Types come from declarations and, for arrays, from docblocks
// (`@param list<float> $values`, `@return array{start: int, end: int}`).

declare(strict_types=1);

/** A value or function REWA cannot use, with the reason. */
final class RewaCannot extends Exception
{
}

final class RewaRunner
{
    private const CAP = 1048576;
    private const ANY = ['t' => 'union', 'of' => [['t' => 'null'], ['t' => 'bool'], ['t' => 'int'], ['t' => 'float'], ['t' => 'str']], 'any' => true];
    private const INT = ['t' => 'int', 'range' => ['min' => '-9223372036854775808', 'max' => '9223372036854775807']];

    // ---- Types --------------------------------------------------------------

    /** @param list<array<string, mixed>> $of */
    private static function union(array $of): array
    {
        $once = [];
        foreach ($of as $m) {
            foreach (($m['t'] === 'union' ? $m['of'] : [$m]) as $x) {
                $once[serialize($x)] = $x;
            }
        }
        return count($once) === 1 ? array_values($once)[0] : ['t' => 'union', 'of' => array_values($once)];
    }

    private static function named(string $name, ?ReflectionClass $in, int $depth): array
    {
        $plain = strtolower(ltrim($name, '\\'));
        switch ($plain) {
            case 'int': case 'integer': case 'positive-int': case 'negative-int': case 'non-negative-int': case 'non-zero-int':
                return self::INT;
            case 'float': case 'double':
                return ['t' => 'float'];
            case 'number': case 'int|float':
                return ['t' => 'float'];
            case 'bool': case 'boolean': case 'true': case 'false':
                return ['t' => 'bool'];
            case 'string': case 'non-empty-string': case 'numeric-string': case 'class-string': case 'lowercase-string':
                return ['t' => 'str'];
            case 'null': case 'void': case 'never':
                return ['t' => 'null'];
            case 'mixed': case 'scalar': case 'object': case 'stdclass':
                return self::ANY;
            case 'array': case 'iterable': case 'traversable': case 'generator': case 'list': case 'non-empty-list': case 'non-empty-array':
                return ['t' => 'list', 'of' => self::ANY, 'loose' => true];
            case 'callable': case 'closure': case 'resource':
                throw new RewaCannot("type $name has no value form");
            case 'self': case 'static': case '$this':
                $class = $in?->getName();
                break;
            default:
                $class = ltrim($name, '\\');
                if ($name[0] !== '\\' && $in !== null && $in->getNamespaceName() !== '' && !class_exists($class) && !interface_exists($class)) {
                    $class = $in->getNamespaceName() . '\\' . $class;
                }
        }
        if ($depth > 8) {
            throw new RewaCannot('a type that contains itself');
        }
        if ($class === null || (!class_exists($class) && !interface_exists($class) && !enum_exists($class))) {
            throw new RewaCannot("type $name is not known");
        }
        if (is_a($class, DateTimeInterface::class, true)) {
            return ['t' => 'datetime', 'class' => $class === DateTime::class ? DateTime::class : DateTimeImmutable::class];
        }
        $c = new ReflectionClass($class);
        if ($c->isEnum()) {
            return ['t' => 'str', 'values' => array_map(fn ($e) => self::label($e), $class::cases()), 'enum' => $class];
        }
        if (is_a($class, Traversable::class, true)) {
            return ['t' => 'list', 'of' => self::ANY];
        }
        $fields = [];
        foreach ($c->getProperties(ReflectionProperty::IS_PUBLIC) as $p) {
            if (!$p->isStatic()) {
                $fields[] = ['name' => $p->getName(), 'type' => self::type($p->getType(), self::tag('var', '', (string) $p->getDocComment()), $c, $depth + 1)];
            }
        }
        if ($fields === [] || $c->isAbstract() || $c->isInternal()) {
            throw new RewaCannot("type $name has no value form");
        }
        return ['t' => 'map', 'key' => ['t' => 'str'], 'value' => self::union(array_column($fields, 'type')), 'object' => true, 'fields' => $fields, 'class' => $class];
    }

    private static function label(UnitEnum $e): string
    {
        return $e instanceof BackedEnum ? (string) $e->value : $e->name;
    }

    /** The declared type, made precise by the docblock where PHP can only say `array` or nothing. */
    private static function type(?ReflectionType $t, ?string $doc, ?ReflectionClass $in, int $depth): ?array
    {
        $declared = null;
        if ($t instanceof ReflectionNamedType) {
            $declared = self::named($t->getName(), $in, $depth);
            if ($t->allowsNull() && $t->getName() !== 'null' && $t->getName() !== 'mixed') {
                $declared = self::union([$declared, ['t' => 'null']]);
            }
        } elseif ($t instanceof ReflectionUnionType) {
            $names = array_map(fn ($x) => strtolower((string) $x), $t->getTypes());
            $declared = self::union(array_map(fn ($x) => self::named((string) $x, $in, $depth), $t->getTypes()));
            // int|float is what PHP calls a number.
            if (in_array('int', $names, true) && in_array('float', $names, true)) {
                $declared = self::union(array_merge(array_values(array_filter($declared['of'], fn ($m) => $m['t'] !== 'int' && $m['t'] !== 'float')), [['t' => 'float', 'number' => true]]));
            }
        } elseif ($t !== null) {
            throw new RewaCannot("type $t has no value form");
        }
        if ($doc !== null && ($declared === null || str_contains(serialize($declared), '"any"') || str_contains(serialize($declared), '"loose"'))) {
            try {
                $at = 0;
                return self::docType($doc, $at, $in, $depth);
            } catch (RewaCannot $e) {
                if ($declared === null) {
                    throw $e;
                }
            }
        }
        return $declared;
    }

    private static function docType(string $s, int &$i, ?ReflectionClass $in, int $depth): array
    {
        $of = [];
        do {
            $of[] = self::docMember($s, $i, $in, $depth);
        } while (preg_match('/\G\s*\|\s*/', $s, $m, 0, $i) && ($i += strlen($m[0])) > 0);
        $names = array_column($of, 't');
        if (in_array('int', $names, true) && in_array('float', $names, true)) {
            $of = array_merge(array_filter($of, fn ($m) => $m['t'] !== 'int' && $m['t'] !== 'float'), [['t' => 'float', 'number' => true]]);
        }
        return self::union(array_values($of));
    }

    private static function docMember(string $s, int &$i, ?ReflectionClass $in, int $depth): array
    {
        $eat = function (string $re) use ($s, &$i): ?string {
            if (!preg_match('/\G\s*(?:' . $re . ')/', $s, $m, 0, $i)) {
                return null;
            }
            $i += strlen($m[0]);
            return trim($m[0]);
        };
        $null = $eat('\?') !== null;
        if ($eat('\(') !== null) {
            $t = self::docType($s, $i, $in, $depth + 1);
            $eat('\)');
        } elseif (($text = $eat('\'[^\']*\'|"[^"]*"')) !== null) {
            $t = ['t' => 'str'];
        } elseif ($eat('-?\d+\b') !== null) {
            $t = self::INT;
        } else {
            $name = $eat('\\\\?[A-Za-z_][\w\\\\-]*');
            if ($name === null) {
                throw new RewaCannot('a docblock type REWA cannot read: ' . substr($s, 0, 60));
            }
            $low = strtolower($name);
            if ($eat('<') !== null) {
                if ($low === 'int') {
                    preg_match('/\G[^>]*>/', $s, $m, 0, $i);
                    $i += strlen($m[0] ?? '');
                    $t = self::INT;
                } else {
                    $args = [self::docType($s, $i, $in, $depth + 1)];
                    while ($eat(',') !== null) {
                        $args[] = self::docType($s, $i, $in, $depth + 1);
                    }
                    $eat('>');
                    $t = count($args) === 2 && $low !== 'generator' ? ['t' => 'map', 'key' => $args[0], 'value' => $args[1]] : ['t' => 'list', 'of' => end($args)];
                }
            } elseif ($low === 'array' && $eat('\{') !== null) {
                $fields = [];
                while ($eat('\}') === null) {
                    $key = $eat('[\'"]?[\w-]+[\'"]?\??\s*:');
                    if ($key === null) {
                        throw new RewaCannot('an array shape REWA cannot read');
                    }
                    $optional = str_contains($key, '?');
                    $fields[] = ['name' => trim($key, "'\"?: "), 'type' => self::docType($s, $i, $in, $depth + 1)] + ($optional ? ['optional' => true] : []);
                    $eat(',');
                }
                $t = ['t' => 'map', 'key' => ['t' => 'str'], 'value' => self::union(array_column($fields, 'type')), 'object' => true, 'fields' => $fields];
            } else {
                $t = self::named($name, $in, $depth);
            }
        }
        while ($eat('\[\]') !== null) {
            $t = ['t' => 'list', 'of' => $t];
        }
        return $null ? self::union([$t, ['t' => 'null']]) : $t;
    }

    /** Text after `@param`, `@return` or `@var`, starting at its type. */
    private static function tag(string $tag, string $variable, string $doc): ?string
    {
        $doc = preg_replace('/^\s*\*+ ?/m', '', trim($doc, "/* \t\n\r"));
        foreach (["phpstan-$tag", "psalm-$tag", $tag] as $name) {
            if ($variable === '') {
                if (preg_match('/@' . $name . '\s+(.+)/', $doc, $m)) {
                    return $m[1];
                }
            } elseif (preg_match('/@' . $name . '\s+([^@$]+?)\s*&?(?:\.\.\.)?\$' . preg_quote($variable, '/') . '\b/', $doc, $m)) {
                return $m[1];
            }
        }
        return null;
    }

    /** Whether a type leaves its members open, as `array` alone does. */
    private static function loose(?array $t): bool
    {
        if ($t === null || isset($t['any']) || isset($t['loose'])) {
            return $t !== null;
        }
        foreach ([$t['key'] ?? null, $t['value'] ?? null, ...($t['t'] === 'union' ? $t['of'] : [$t['of'] ?? null])] as $m) {
            if (self::loose($m)) {
                return true;
            }
        }
        return false;
    }

    /** Without the keys only this runner uses. */
    private static function shown(array $t): array
    {
        unset($t['class'], $t['enum'], $t['any'], $t['loose'], $t['number']);
        foreach (['key', 'value'] as $k) {
            if (isset($t[$k])) {
                $t[$k] = self::shown($t[$k]);
            }
        }
        if (isset($t['of'])) {
            $t['of'] = $t['t'] === 'union' ? array_map(self::shown(...), $t['of']) : self::shown($t['of']);
        }
        if (isset($t['fields'])) {
            $t['fields'] = array_map(fn ($f) => ['type' => self::shown($f['type'])] + $f, $t['fields']);
        }
        return $t;
    }

    // ---- Values -------------------------------------------------------------

    private static function same(string $s): string
    {
        return strtolower(str_replace(['_', '-'], '', $s));
    }

    private static function member(?array $type, string ...$tags): ?array
    {
        foreach ($type === null ? [] : ($type['t'] === 'union' ? $type['of'] : [$type]) as $m) {
            if (in_array($m['t'], $tags, true)) {
                return $m;
            }
        }
        return null;
    }

    private static function number(string $v): float
    {
        return match ($v) {
            'nan' => NAN, 'inf' => INF, '-inf' => -INF, default => (float) $v,
        };
    }

    public static function decode(array $w, ?array $type): mixed
    {
        $v = $w['v'] ?? null;
        $free = $type === null || isset($type['any']) || isset($type['loose']);
        switch ($w['t']) {
            case 'null':
            case 'undefined':
                if ($free || self::member($type, 'null') !== null) {
                    return null;
                }
                throw new RewaCannot('null does not fit ' . $type['t']);
            case 'bool':
                if ($free || self::member($type, 'bool') !== null) {
                    return $v;
                }
                break;
            case 'int':
            case 'float':
                $int = self::member($type, 'int');
                $float = self::member($type, 'float');
                $n = $w['t'] === 'int' ? null : self::number($v);
                $whole = $n === null || ($n === floor($n) && abs($n) < 9007199254740992.0 && !($n === 0.0 && $v[0] === '-'));
                // A number without a declared type is an int when it is whole, as PHP code would write it.
                if ($whole && ($int !== null || $free || isset($float['number']))) {
                    $text = $n === null ? $v : sprintf('%.0f', $n);
                    if ((string) (int) $text === $text) {
                        return (int) $text;
                    }
                    if ($int !== null || $n === null) {
                        throw new RewaCannot("the integer $text does not fit int");
                    }
                }
                if ($float !== null || $free) {
                    return $n ?? (float) $v;
                }
                if (self::member($type, 'decimal') !== null || $int !== null) {
                    throw new RewaCannot("the number $v does not fit int");
                }
                break;
            case 'str':
                $m = self::member($type, 'str');
                if (isset($m['enum'])) {
                    foreach ($m['enum']::cases() as $e) {
                        if (self::label($e) === $v || self::same($e->name) === self::same($v)) {
                            return $e;
                        }
                    }
                    throw new RewaCannot("no {$m['enum']} for $v");
                }
                if ($free || $m !== null) {
                    return $v;
                }
                break;
            case 'decimal':
                return $v;
            case 'bytes':
                return base64_decode($v);
            case 'datetime':
                $ms = (int) $v['ms'];
                $s = intdiv($ms - (($ms % 1000) + 1000) % 1000, 1000);
                $class = self::member($type, 'datetime')['class'] ?? DateTimeImmutable::class;
                return $class::createFromFormat('U.v', sprintf('%d.%03d', $s, $ms - $s * 1000))->setTimezone(new DateTimeZone($v['zone'] ?? 'UTC'));
            case 'list':
            case 'set':
                $m = self::member($type, 'list');
                if ($free || $m !== null || self::member($type, 'map') !== null) {
                    return array_map(fn ($x) => self::decode($x, isset($m['loose']) ? null : ($m['of'] ?? null)), $v);
                }
                break;
            case 'map':
                $m = self::member($type, 'map');
                if (isset($m['class'])) {
                    return self::object($m, $v);
                }
                if ($free || $m !== null || self::member($type, 'list') !== null) {
                    $out = [];
                    $fields = array_column($m['fields'] ?? [], 'type', 'name');
                    foreach ($v as [$k, $x]) {
                        $key = self::decode($k, null);
                        if (!is_int($key) && !is_string($key)) {
                            throw new RewaCannot('a PHP array key is an int or a string');
                        }
                        $out[$key] = self::decode($x, $fields[$key] ?? $m['value'] ?? null);
                    }
                    return $out;
                }
                break;
        }
        throw new RewaCannot("a value of kind {$w['t']} does not fit " . ($type['t'] ?? 'mixed'));
    }

    private static function object(array $type, array $entries): object
    {
        $c = new ReflectionClass($type['class']);
        $types = [];
        foreach ($type['fields'] as $f) {
            $types[self::same($f['name'])] = $f;
        }
        $given = [];
        foreach ($entries as [$k, $x]) {
            $f = $types[self::same((string) $k['v'])] ?? throw new RewaCannot("{$c->getShortName()} has no property for {$k['v']}");
            $given[self::same($f['name'])] = self::decode($x, $f['type']);
        }
        $args = [];
        foreach ($c->getConstructor()?->getParameters() ?? [] as $p) {
            $key = self::same($p->getName());
            if (array_key_exists($key, $given)) {
                $args[$p->getName()] = $given[$key];
                unset($given[$key]);
            } elseif (!$p->isOptional()) {
                if (!$p->allowsNull()) {
                    throw new RewaCannot("{$c->getShortName()} needs a value for {$p->getName()}");
                }
                $args[$p->getName()] = null;
            }
        }
        $o = $c->newInstanceArgs($args);
        foreach ($given as $key => $x) {
            $o->{$types[$key]['name']} = $x;
        }
        return $o;
    }

    public static function encode(mixed $v, int $depth = 1): array
    {
        if ($depth > 64) {
            throw new RewaCannot('the result nests deeper than 64 levels');
        }
        if ($v === null) {
            return ['t' => 'null'];
        }
        if (is_bool($v)) {
            return ['t' => 'bool', 'v' => $v];
        }
        if (is_int($v)) {
            return ['t' => 'int', 'v' => (string) $v];
        }
        if (is_float($v)) {
            return ['t' => 'float', 'v' => is_nan($v) ? 'nan' : (is_infinite($v) ? ($v > 0 ? 'inf' : '-inf') : json_encode($v))];
        }
        if (is_string($v)) {
            // Text cut in the middle of a character is no text any more.
            return preg_match('//u', $v) ? ['t' => 'str', 'v' => $v] : ['t' => 'bytes', 'v' => base64_encode($v)];
        }
        if ($v instanceof UnitEnum) {
            return ['t' => 'str', 'v' => self::label($v)];
        }
        if ($v instanceof DateTimeInterface) {
            $zone = $v->getTimezone()->getName();
            return ['t' => 'datetime', 'v' => ['ms' => (string) ($v->getTimestamp() * 1000 + (int) $v->format('v'))] + (str_contains($zone, '/') ? ['zone' => $zone] : [])];
        }
        if (is_array($v) || $v instanceof Traversable) {
            if (is_array($v) && !array_is_list($v)) {
                $entries = [];
                foreach ($v as $k => $x) {
                    $entries[] = [self::encode($k), self::encode($x, $depth + 1)];
                }
                return ['t' => 'map', 'v' => $entries];
            }
            return ['t' => 'list', 'v' => array_map(fn ($x) => self::encode($x, $depth + 1), is_array($v) ? $v : iterator_to_array($v, false))];
        }
        if (is_object($v) && !$v instanceof Closure) {
            $entries = [];
            foreach (get_object_vars($v) as $k => $x) {
                $entries[] = [self::encode((string) $k), self::encode($x, $depth + 1)];
            }
            if ($entries !== [] || $v instanceof stdClass) {
                return ['t' => 'map', 'v' => $entries, 'object' => true];
            }
        }
        throw new RewaCannot('a result of type ' . get_debug_type($v) . ' has no value form; return an array or an object with public properties');
    }

    // ---- Program ------------------------------------------------------------

    /** Loads the files; a class that another file needs first is found by its name. */
    public static function load(string $root, array $files): void
    {
        if (is_file("$root/vendor/autoload.php")) {
            require_once "$root/vendor/autoload.php";
        }
        $classes = [];
        $wanted = [];
        foreach ($files as $f) {
            $text = file_get_contents("$root/$f");
            $namespace = preg_match('/^\s*namespace\s+([\w\\\\]+)/m', $text, $m) ? $m[1] . '\\' : '';
            preg_match_all('/^\s*(?:(?:final|abstract|readonly)\s+)*(?:class|interface|trait|enum)\s+(\w+)/m', $text, $m);
            foreach ($m[1] as $name) {
                $classes[strtolower($namespace . $name)] = "$root/$f";
            }
            // A script runs on its own; it is not part of the library.
            if (!str_starts_with($text, '#!') && !preg_match('/^(?:exit|die)\b/m', $text)) {
                $wanted[] = "$root/$f";
            }
        }
        spl_autoload_register(function (string $name) use ($classes): void {
            if (isset($classes[strtolower($name)])) {
                require_once $classes[strtolower($name)];
            }
        });
        foreach ($wanted as $f) {
            require_once $f;
        }
    }

    /** @return array<string, array{owner: string, file: string, f: ReflectionFunctionAbstract}> */
    /** @var array<string, array{owner: string, file: string, methods: list<string>}> Public classes with methods that no Case can call. */
    private static array $leftOut = [];

    private static function uncalled(ReflectionClass $c, bool $create): array
    {
        $plain = ['jsonserialize'];
        foreach ($c->getProperties() as $p) {
            $n = strtolower($p->getName());
            array_push($plain, $n, "get$n", "set$n", "is$n");
        }
        $out = [];
        foreach ($c->getMethods(ReflectionMethod::IS_PUBLIC) as $m) {
            $free = $m->isStatic() && !$c->isEnum() || $create;
            if (!$free && !$m->isInternal() && !$m->isAbstract() && $m->getDeclaringClass()->getName() === $c->getName() && !str_starts_with($m->getName(), '__') && !in_array(strtolower($m->getName()), $plain, true)) {
                $out[] = $m->getName();
            }
        }
        return $out;
    }

    public static function functions(string $root, array $files): array
    {
        $own = [];
        foreach ($files as $f) {
            $own[strtolower(str_replace('\\', '/', (string) realpath("$root/$f")))] = $f;
        }
        $in = fn ($r) => $own[strtolower(str_replace('\\', '/', (string) $r->getFileName()))] ?? null;
        $out = [];
        foreach (get_defined_functions()['user'] as $name) {
            $f = new ReflectionFunction($name);
            if ($in($f) !== null) {
                $out[$f->getName()] = ['owner' => $f->getNamespaceName(), 'file' => $in($f), 'f' => $f];
            }
        }
        foreach (get_declared_classes() as $name) {
            $c = new ReflectionClass($name);
            if ($in($c) === null || $c->isAnonymous() || $c->isSubclassOf(Throwable::class)) {
                continue;
            }
            $create = $c->isInstantiable() && ($c->getConstructor()?->getNumberOfParameters() ?? 0) === 0;
            if (($methods = self::uncalled($c, $create)) !== []) {
                self::$leftOut[$c->getShortName()] = ['owner' => $name, 'file' => $in($c), 'methods' => $methods];
            }
            if ($c->isEnum()) {
                continue;
            }
            foreach ($c->getMethods(ReflectionMethod::IS_PUBLIC) as $m) {
                if ($m->getDeclaringClass()->getName() !== $name || str_starts_with($m->getName(), '__') || $m->isAbstract() || (!$m->isStatic() && !$create)) {
                    continue;
                }
                $symbol = $c->getShortName() . '::' . $m->getName();
                $out[isset($out[$symbol]) ? $name . '::' . $m->getName() : $symbol] = ['owner' => $name, 'file' => $in($c), 'f' => $m];
            }
        }
        ksort($out);
        return $out;
    }

    /** @return array{params: list<?array>, returns: ?array, error: ?string} */
    public static function types(ReflectionFunctionAbstract $f): array
    {
        $in = $f instanceof ReflectionMethod ? $f->getDeclaringClass() : null;
        $doc = (string) $f->getDocComment();
        $error = null;
        $read = function (string $what, ?ReflectionType $t, ?string $text) use ($in, &$error): ?array {
            try {
                return self::type($t, $text, $in, 0);
            } catch (RewaCannot $e) {
                $error ??= "$what: {$e->getMessage()}";
                return self::ANY;
            }
        };
        $params = [];
        foreach ($f->getParameters() as $p) {
            if ($p->isVariadic()) {
                $error ??= "parameter {$p->getName()}: a variadic parameter has no fixed count";
            }
            $params[] = $read("parameter {$p->getName()}", $p->getType(), self::tag('param', $p->getName(), $doc));
        }
        return ['params' => $params, 'returns' => $read('result', $f->getReturnType(), self::tag('return', '', $doc)), 'error' => $error];
    }

    public static function list(array $functions): void
    {
        foreach ($functions as $symbol => ['owner' => $owner, 'file' => $file, 'f' => $f]) {
            $t = self::types($f);
            $params = [];
            foreach ($f->getParameters() as $i => $p) {
                $params[] = ['name' => $p->getName(), 'type' => $t['params'][$i] === null ? null : self::shown($t['params'][$i])] + ($p->isPassedByReference() || self::member($t['params'][$i], 'map')['class'] ?? false ? ['mutable' => true] : []) + (self::loose($t['params'][$i]) ? ['loose' => true] : []) + ($p->isDefaultValueAvailable() ? ['optional' => true] : []);
            }
            $line = ['owner' => $owner, 'name' => $f->getShortName(), 'symbol' => (string) $symbol, 'file' => $file, 'params' => $params, 'returns' => $t['returns'] === null ? null : self::shown($t['returns'])];
            fwrite(STDOUT, json_encode($line + ($t['error'] === null ? [] : ['error' => $t['error']]), JSON_UNESCAPED_SLASHES) . "\n");
        }
        foreach (self::$leftOut as $class => $c) {
            $line = ['owner' => $c['owner'], 'name' => $class, 'symbol' => $class, 'file' => $c['file'], 'params' => [], 'returns' => null, 'whole' => true, 'error' => 'REWA cannot create an object of this class, so its methods are not compared: ' . implode(', ', $c['methods'])];
            fwrite(STDOUT, json_encode($line, JSON_UNESCAPED_SLASHES) . "\n");
        }
    }

    /** @param list<?array> $types */
    /** The classes an error extends, and whether the program declares it itself. */
    private static function family(Throwable $e): array
    {
        $c = new ReflectionClass($e);
        $bases = [];
        for ($p = $c->getParentClass(); $p !== false; $p = $p->getParentClass()) {
            $bases[] = $p->getShortName();
        }
        return ['bases' => $bases] + ($c->isInternal() ? [] : ['own' => true]);
    }

    public static function call(ReflectionFunctionAbstract $f, array $types, array $line): array
    {
        date_default_timezone_set($line['env']['zone']);
        if (class_exists('Locale')) {
            Locale::setDefault($line['env']['locale']);
        }
        mt_srand((int) $line['env']['seed']);
        $values = [];
        $refs = [];
        try {
            $params = $f->getParameters();
            if (count($line['args']) !== count($params)) {
                throw new RewaCannot("{$f->getName()} takes " . count($params) . ' arguments, not ' . count($line['args']));
            }
            foreach ($params as $i => $p) {
                $w = $line['args'][$i];
                // A default stands for what is left out, and for null where the type has no null.
                if ($p->isDefaultValueAvailable() && ($w['t'] === 'undefined' || ($w['t'] === 'null' && !$p->allowsNull()))) {
                    $values[$i] = null;
                    continue;
                }
                $values[$i] = self::decode($w, $types[$i]);
                // An argument behind one that is left out goes by its name.
                $refs[count($refs) === $i ? $i : $p->getName()] = &$values[$i];
            }
        } catch (RewaCannot $e) {
            return ['v' => 1, 'kind' => 'unbuildable', 'reason' => $e->getMessage()];
        }
        // What the port writes for each argument before the call, to know one it leaves alone.
        $before = [];
        foreach ($line['mutable'] as $m) {
            $before[$m['position']] = self::encode($values[$m['position']]);
        }
        $level = ob_get_level();
        ob_start();
        try {
            $v = $f instanceof ReflectionMethod ? $f->invokeArgs($f->isStatic() ? null : $f->getDeclaringClass()->newInstance(), $refs) : $f->invokeArgs($refs);
            // Inside the try: a generator runs, and may throw, while it is read.
            $o = ['kind' => 'return', 'value' => self::encode($v)];
        } catch (RewaCannot $e) {
            throw $e;
        } catch (Throwable $e) {
            $o = ['kind' => 'throw', 'error' => ['kind' => (new ReflectionClass($e))->getShortName(), 'message' => mb_scrub_or($e->getMessage())] + self::family($e)];
        } finally {
            while (ob_get_level() > $level + 1) {
                ob_end_flush();
            }
            $text = (string) ob_get_clean();
        }
        $over = strlen($text) > self::CAP;
        $mutated = array_map(function ($m) use (&$values, $before) {
            $now = self::encode($values[$m['position']]);
            return ['position' => $m['position'], 'value' => $now] + ($now === $before[$m['position']] ? ['same' => true] : []);
        }, $line['mutable']);
        return ['v' => 1] + $o + ['stdout' => $over ? '' : mb_scrub_or($text), 'mutated' => $mutated] + ($over ? ['stdoutOverflow' => true] : []);
    }
}

/** Text as valid UTF-8, for messages and output. */
function mb_scrub_or(string $s): string
{
    return preg_match('//u', $s) ? $s : (string) json_decode((string) json_encode($s, JSON_INVALID_UTF8_SUBSTITUTE));
}

(function (array $argv): void {
    ini_set('serialize_precision', '-1');
    ini_set('precision', '14');
    [, $root, $list, $mode] = $argv;
    $files = json_decode(file_get_contents($list), true);
    try {
        // Whatever a file prints while it loads is not a result.
        ob_start();
        RewaRunner::load($root, $files);
        ob_end_clean();
        if (getenv('REWA_STRICT') === '1') {
            // While REWA finds out what a parameter takes, a warning means that this value is not it. One about a file says nothing.
            set_error_handler(fn (int $n, string $m) => error_reporting() & $n ? throw new ErrorException($m, 0, $n) : true);
        }
        $functions = RewaRunner::functions($root, $files);
        if ($mode === 'list') {
            RewaRunner::list($functions);
            return;
        }
        $types = [];
        while (($l = fgets(STDIN)) !== false) {
            if (trim($l) === '') {
                continue;
            }
            $line = json_decode($l, true, 512, JSON_BIGINT_AS_STRING);
            if ($line === null) {
                $o = ['v' => 1, 'kind' => 'unbuildable', 'reason' => 'the Case holds text that is not valid Unicode'];
            } else {
                $symbol = $line['unit']['symbol'];
                $f = $functions[$symbol]['f'] ?? throw new RewaCannot("no function $symbol");
                $types[$symbol] ??= RewaRunner::types($f)['params'];
                $o = RewaRunner::call($f, $types[$symbol], $line);
            }
            fwrite(STDOUT, json_encode($o, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n");
        }
    } catch (Throwable $e) {
        while (ob_get_level() > 0) {
            ob_end_clean();
        }
        fwrite(STDERR, $e instanceof RewaCannot ? $e->getMessage() . "\n" : get_class($e) . ": {$e->getMessage()} in {$e->getFile()}:{$e->getLine()}\n");
        exit(2);
    }
})($argv);
