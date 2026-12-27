# frozen_string_literal: true

# REWA runner for Ruby: lists the public methods of a program and calls them on
# Case lines. The protocol is described in src/adapters/lang/kit.ts and
# src/engine/harness-protocol.ts.
#
#   ruby runner.rb <root> <files.json> list|run
#
# Callable: top-level methods, module functions, class methods, and public
# methods of a class whose `new` takes no arguments. Types come from YARD tags
# (`@param values [Array<Float>]`, `@return [Hash{String => Integer}]`); without
# them REWA takes the types from the values in the tests.

require "json"
require "set"
require "stringio"
require "time"
require "bigdecimal"

module RewaRunner
  # A value or function REWA cannot use, with the reason.
  class Cannot < StandardError; end

  STDOUT_CAP = 1_048_576
  ANY = { "t" => "union", "of" => %w[null bool int float str].map { |t| { "t" => t } }, "any" => true }.freeze
  OUT = $stdout.dup
  OUT.binmode

  Function = Struct.new(:owner, :name, :symbol, :file, :line, :method, :klass)

  module_function

  # ---- Types ------------------------------------------------------------------

  def union(of)
    once = of.flat_map { |m| m["t"] == "union" ? m["of"] : [m] }.uniq
    once.size == 1 ? once[0] : { "t" => "union", "of" => once }
  end

  # A YARD type list: "String, nil", "Array<Float>", "Hash{String => Integer}", "Array(Float, Float)".
  class Yard
    def initialize(text, scope)
      @s = text
      @i = 0
      @scope = scope
    end

    def eat(re)
      m = /\G\s*#{re}/.match(@s, @i) or return nil
      @i = m.end(0)
      m[0].strip
    end

    def types(stop)
      of = [one]
      of << one while eat(/,/)
      raise Cannot, "a YARD type REWA cannot read: #{@s}" if stop && !eat(stop)

      of
    end

    def type = RewaRunner.union(types(nil))

    def one
      name = eat(/[A-Z_a-z][\w:]*/) or raise Cannot, "a YARD type REWA cannot read: #{@s}"
      if eat(/\{/)
        key = RewaRunner.union(types(/=>/))
        return { "t" => "map", "key" => key, "value" => RewaRunner.union(types(/\}/)) }
      end
      if eat(/\(/)
        items = types(/\)/)
        return { "t" => "list", "of" => RewaRunner.union(items), "items" => items }
      end
      if eat(/</)
        args = types(/>/)
        return { "t" => "set", "of" => RewaRunner.union(args) } if name == "Set"
        return { "t" => "map", "key" => args[0], "value" => args[1] } if name == "Hash" && args.size == 2

        return { "t" => "list", "of" => RewaRunner.union(args) }
      end
      RewaRunner.named(name, @scope)
    end
  end

  def named(name, scope)
    case name
    when "Integer" then { "t" => "int" }
    when "Float", "Numeric", "Rational" then { "t" => "float", "number" => name != "Float" }
    when "BigDecimal" then { "t" => "decimal" }
    when "String" then { "t" => "str" }
    when "Symbol" then { "t" => "str", "symbol" => true }
    when "Boolean", "Bool", "TrueClass", "FalseClass", "true", "false" then { "t" => "bool" }
    when "nil", "NilClass", "void" then { "t" => "null" }
    when "Time", "DateTime" then { "t" => "datetime" }
    when "Array", "Enumerable", "Enumerator" then { "t" => "list", "of" => ANY }
    when "Hash" then { "t" => "map", "key" => { "t" => "str", "any" => true }, "value" => ANY }
    when "Object", "BasicObject", "untyped" then ANY
    else
      c = scope && scope.const_defined?(name) ? scope.const_get(name) : (Object.const_defined?(name) ? Object.const_get(name) : nil)
      raise Cannot, "type #{name} has no value form" unless c.is_a?(Class) && c.respond_to?(:members)

      { "t" => "map", "key" => { "t" => "str" }, "value" => ANY, "object" => true, "fields" => c.members.map { |m| { "name" => m.to_s, "type" => ANY } }, "class" => c }
    end
  end

  def tag_text(comment, tag, name)
    pattern = name ? /@#{tag}\s+(?:#{name}\s+\[(.+?)\](?:\s|$)|\[(.+?)\]\s+#{name}\b)/ : /@#{tag}\s+\[(.+?)\](?:\s|$)/
    m = pattern.match(comment)
    m && (m[1] || m[2])
  end

  def comment_above(file, line)
    lines = (@sources ||= {})[file] ||= File.readlines(file, encoding: "UTF-8")
    from = line - 2
    from -= 1 while from >= 0 && lines[from] =~ /^\s*(private_class_method|module_function|public|sig\b)/
    out = []
    while from >= 0 && (m = /^\s*#\s?(.*)$/.match(lines[from]))
      out.unshift(m[1])
      from -= 1
    end
    out.join("\n")
  end

  # Whether a type leaves its members open, as `Hash` and `Array` alone do.
  def loose?(t) = !t.nil? && (t["any"] ? true : [t["of"], t["key"], t["value"]].flatten.compact.any? { |m| loose?(m) })

  def shown(t)
    return nil if t.nil?

    t = t.reject { |k, _| %w[any number symbol class].include?(k) }
    t["of"] = t["t"] == "union" ? t["of"].map { |m| shown(m) } : shown(t["of"]) if t["of"]
    %w[key value].each { |k| t[k] = shown(t[k]) if t[k] }
    t["items"] = t["items"].map { |m| shown(m) } if t["items"]
    t["fields"] = t["fields"].map { |f| f.merge("type" => shown(f["type"])) } if t["fields"]
    t
  end

  def types_of(f)
    @types ||= {}
    @types[f.symbol] ||= begin
      comment = comment_above(f.method.source_location[0], f.method.source_location[1])
      error = nil
      read = lambda do |what, text|
        text && Yard.new(text, f.owner).type
      rescue Cannot => e
        error ||= "#{what}: #{e.message}"
        ANY
      end
      params = f.method.parameters.map do |kind, name|
        error ||= "parameter #{name}: a splat has no fixed count" if %i[rest keyrest].include?(kind)
        error ||= "parameter #{name}: a block has no value form" if kind == :block
        read.call("parameter #{name}", tag_text(comment, "param", name.to_s))
      end
      { params: params, returns: read.call("result", tag_text(comment, "return", nil)), error: error }
    end
  end

  # ---- Values -----------------------------------------------------------------

  def same(s) = s.to_s.delete("_-").downcase

  def member(type, *tags)
    return nil if type.nil?

    (type["t"] == "union" ? type["of"] : [type]).find { |m| tags.include?(m["t"]) }
  end

  def number(v)
    case v
    when "nan" then Float::NAN
    when "inf" then Float::INFINITY
    when "-inf" then -Float::INFINITY
    else Float(v)
    end
  end

  def decode(w, type)
    free = type.nil? || type["any"]
    v = w["v"]
    fits = ->(*tags) { free || member(type, *tags) }
    case w["t"]
    when "null", "undefined"
      return nil if fits.call("null")

      raise Cannot, "nil does not fit #{type["t"]}"
    when "bool"
      return v if fits.call("bool")
    when "int", "float"
      float = member(type, "float")
      n = w["t"] == "int" ? Integer(v) : number(v)
      whole = n.is_a?(Integer) || (n.finite? && n == n.floor && n.abs < 9_007_199_254_740_992 && !(n.zero? && v.start_with?("-")))
      # A number without a declared type is an Integer when it is whole, as Ruby code would write it.
      return n.to_i if whole && (free || member(type, "int") || float&.fetch("number", false))
      return n.to_f if free || float
      raise Cannot, "the number #{v} does not fit Integer" if member(type, "int")
    when "str"
      m = member(type, "str")
      return m && m["symbol"] ? v.to_sym : +v if fits.call("str")
    when "decimal"
      return BigDecimal(v)
    when "bytes"
      return v.unpack1("m0")
    when "datetime"
      ms = Integer(v["ms"])
      return Time.at(ms / 1000, ms % 1000, :millisecond, in: "UTC")
    when "list", "set"
      m = member(type, "list", "set")
      if free || m
        items = v.each_with_index.map { |x, i| decode(x, m && (m["items"]&.at(i) || m["of"])) }
        return m && m["t"] == "set" ? items.to_set : items
      end
    when "map"
      m = member(type, "map")
      return record(m["class"], v) if m && m["class"]

      if free || m
        # A record has names for keys, which Ruby writes as symbols; a dictionary has text.
        return v.to_h do |k, x|
          key = w["object"] && (m.nil? || m["key"]["any"] || m["key"]["symbol"]) ? k["v"].to_sym : decode(k, m && m["key"])
          [key, decode(x, m && m["value"])]
        end
      end
    end
    raise Cannot, "a value of kind #{w["t"]} does not fit #{type ? type["t"] : "Object"}"
  end

  def record(klass, entries)
    given = entries.to_h { |k, x| [same(k["v"]), decode(x, nil)] }
    values = klass.members.to_h { |m| [m, given.delete(same(m))] }
    raise Cannot, "#{klass} has no member #{given.keys.first}" unless given.empty?
    return klass.new(**values) if klass < Data || klass.respond_to?(:keyword_init?) && klass.keyword_init?

    klass.new(*values.values)
  end

  def short(klass) = klass.name.to_s.split("::").last

  # The classes an error extends, and whether the program declares it itself.
  def family(klass)
    bases = klass.ancestors.grep(Class).drop(1).take_while { |c| c != Object }.filter_map { |c| short(c) }
    file = klass.name && Object.const_source_location(klass.name)&.first
    own = file.is_a?(String) && File.expand_path(file).start_with?("#{@root}/")
    { "bases" => bases, **(own ? { "own" => true } : {}) }
  end

  def text(s)
    u = s.encoding == Encoding::UTF_8 || s.encoding == Encoding::ASCII_8BIT || s.encoding == Encoding::US_ASCII ? s.dup.force_encoding("UTF-8") : s.encode("UTF-8")
    u.valid_encoding? ? u : nil
  end

  def encode(v, depth = 1)
    raise Cannot, "the result nests deeper than 64 levels" if depth > 64

    case v
    when nil then { "t" => "null" }
    when true, false then { "t" => "bool", "v" => v }
    when Integer then { "t" => "int", "v" => v.to_s }
    when Float then { "t" => "float", "v" => v.nan? ? "nan" : (v.infinite? ? (v.positive? ? "inf" : "-inf") : v.to_s) }
    when Rational then encode(v.to_f, depth)
    when BigDecimal then { "t" => "decimal", "v" => v.to_s("F") }
    # Text cut in the middle of a character is no text any more.
    when String then (t = text(v)) ? { "t" => "str", "v" => t } : { "t" => "bytes", "v" => [v].pack("m0") }
    when Symbol then { "t" => "str", "v" => v.to_s }
    when Time then { "t" => "datetime", "v" => { "ms" => (v.to_r * 1000).floor.to_s } }
    when Set then { "t" => "set", "v" => v.map { |x| encode(x, depth + 1) } }
    when Hash
      names = !v.empty? && v.keys.all?(Symbol)
      { "t" => "map", "v" => v.map { |k, x| [encode(k, depth + 1), encode(x, depth + 1)] } }.merge(names ? { "object" => true } : {})
    when Struct, Data
      { "t" => "map", "v" => v.to_h.map { |k, x| [encode(k, depth + 1), encode(x, depth + 1)] }, "object" => true }
    when Array, Enumerator, Range then { "t" => "list", "v" => v.map { |x| encode(x, depth + 1) } }
    else
      names = v.instance_variables
      raise Cannot, "a result of type #{v.class} has no value form; return a Hash, a Struct or a Data" if names.empty? || v.is_a?(Proc) || v.is_a?(Module)

      { "t" => "map", "v" => names.map { |n| [encode(n.to_s.delete("@"), depth + 1), encode(v.instance_variable_get(n), depth + 1)] }, "object" => true }
    end
  end

  # ---- Program ----------------------------------------------------------------

  def load_program(root, files)
    [root, File.join(root, "lib")].each { |d| $LOAD_PATH.unshift(d) if File.directory?(d) }
    files.each do |f|
      path = File.join(root, f)
      require File.expand_path(path) unless File.open(path, &:readline).start_with?("#!")
    rescue EOFError
      next
    end
  end

  # Remembers a class or mixin whose public methods no Case can call, because REWA cannot create the object.
  def left_out(mod, where)
    return if mod.is_a?(Class) ? !(mod < Struct || mod < Data) && mod.instance_method(:initialize).arity.between?(-1, 0) : mod.singleton_class.include?(mod)

    plain = %i[to_s to_str inspect hash eql? == <=> to_h to_a to_json each]
    plain |= mod.members if mod.is_a?(Class) && mod.respond_to?(:members)
    names = mod.public_instance_methods(false).select do |n|
      m = mod.instance_method(n)
      # A line with attr_reader only reads a value of the object.
      where[m] && !plain.include?(n) && !n.end_with?("=") && !mod.singleton_methods(false).include?(n) &&
        File.readlines(m.source_location[0], encoding: "UTF-8")[m.source_location[1] - 1] !~ /\battr(_reader|_accessor|_writer)?\b/
    end
    (@left_out ||= {})[mod] = [where[mod.instance_method(names[0])], names.sort] unless names.empty?
  end

  def functions(root, files)
    own = files.to_h { |f| [File.expand_path(File.join(root, f)).downcase, f] }
    where = ->(m) { m.source_location && own[File.expand_path(m.source_location[0]).downcase] }
    out = []
    main = TOPLEVEL_BINDING.receiver
    (Object.private_instance_methods(false) + Object.public_instance_methods(false)).uniq.each do |n|
      m = main.method(n)
      out << Function.new(nil, n.to_s, n.to_s, where[m], m.source_location[1], m, nil) if where[m]
    end
    ObjectSpace.each_object(Module).select { |m| m.name && m != RewaRunner && !m.name.start_with?("RewaRunner") && !m.singleton_class? }.sort_by(&:name).each do |mod|
      next if mod.is_a?(Class) && mod < Exception

      left_out(mod, where)
      # `extend self` makes every method of a module callable on the module.
      names = mod.singleton_methods(false)
      names |= mod.public_instance_methods(false) if !mod.is_a?(Class) && mod.singleton_class.include?(mod)
      names.sort.each do |n|
        m = mod.method(n)
        out << Function.new(mod, n.to_s, "#{mod.name}.#{n}", where[m], m.source_location[1], m, nil) if where[m]
      end
      next unless mod.is_a?(Class) && !(mod < Struct) && !(mod < Data) && mod.instance_method(:initialize).arity.between?(-1, 0)

      mod.public_instance_methods(false).sort.each do |n|
        m = mod.instance_method(n)
        next if !where[m] || n.end_with?("=") || mod.method_defined?("#{n}=")

        out << Function.new(mod, n.to_s, "#{mod.name}##{n}", where[m], m.source_location[1], m, mod)
      end
    end
    out
  end

  def list(functions)
    functions.each do |f|
      t = types_of(f)
      params = f.method.parameters.each_with_index.map do |(kind, name), i|
        { "name" => name.to_s, "type" => shown(t[:params][i]) }
          .merge(member(t[:params][i], "list", "map", "set") || t[:params][i].nil? ? { "mutable" => true } : {}).merge(loose?(t[:params][i]) ? { "loose" => true } : {})
          .merge(%i[opt key].include?(kind) ? { "optional" => true } : {}).merge(leaves_out_to(f, i))
      end
      line = { "owner" => f.owner&.name.to_s, "name" => f.name, "symbol" => f.symbol, "file" => f.file, "params" => params, "returns" => shown(t[:returns]) }
      line["error"] = t[:error] if t[:error]
      OUT.write(JSON.generate(line), "\n")
    end
    (@left_out || {}).each do |mod, (file, names)|
      line = { "owner" => mod.name, "name" => mod.name, "symbol" => mod.name, "file" => file, "params" => [], "returns" => nil, "whole" => true }
      OUT.write(JSON.generate(line.merge("error" => "REWA cannot create an object of this #{mod.class.name.downcase}, so its methods are not compared: #{names.join(", ")}")), "\n")
    end
  end

  # Ruby gives values to these parameters from the left: without this one, none of the later ones can be given.
  def leaves_out_to(f, i)
    params = f.method.parameters
    last = params.rindex { |kind, _| kind == :opt }
    params[i][0] == :opt && last > i && !nil_default?(f, params[i][1]) ? { "leavesOutTo" => last } : {}
  end

  # Whether the default of a parameter is nil: the first `name =` of a method is in its head.
  def nil_default?(f, name)
    file, line = f.method.source_location
    File.readlines(file, encoding: "UTF-8").drop(line - 1).join[/\b#{name}\s*=\s*(\w+)/, 1] == "nil"
  end

  def call(f, line)
    ENV["TZ"] = line["env"]["zone"]
    srand(line["env"]["seed"].to_i)
    types = types_of(f)[:params]
    args = []
    positional = []
    named = {}
    begin
      params = f.method.parameters
      raise Cannot, "#{f.symbol} takes #{params.size} arguments, not #{line["args"].size}" if params.size != line["args"].size

      # A parameter with a default that cannot be nil is left out where the original gets nothing.
      left_out = params.each_with_index.map do |(kind, _), i|
        w = line["args"][i]
        %i[opt key].include?(kind) && (w["t"] == "undefined" || (w["t"] == "null" && !types[i].nil? && !types[i]["any"] && !member(types[i], "null")))
      end
      params.each_with_index do |(kind, name), i|
        if left_out[i]
          args << nil
          # Ruby gives values to these parameters from the left, so none is left out in front of a given one. nil says the same where it is the default.
          later = params.each_index.find { |k| k > i && kind == :opt && params[k][0] == :opt && !left_out[k] } or next
          raise Cannot, "Ruby cannot leave out #{name} and give #{params[later][1]}" unless nil_default?(f, name)

          positional << nil
          next
        end
        args << decode(line["args"][i], types[i])
        %i[key keyreq].include?(kind) ? named[name] = args[-1] : positional << args[-1]
      end
    rescue Cannot => e
      return { "v" => 1, "kind" => "unbuildable", "reason" => e.message }
    end
    texts = args.each_with_index.select { |a, _| a.is_a?(String) }.map { |a, i| [a, a.dup, i] }
    # What the port writes for each argument before the call, to know one it leaves alone.
    before = line["mutable"].to_h { |p| [p["position"], encode(args[p["position"]])] }
    console = $stdout
    $stdout = captured = StringIO.new(+"")
    begin
      m = f.klass ? f.method.bind(f.klass.new) : f.method
      o = { "kind" => "return", "value" => encode(m.call(*positional, **named)) }
    rescue Cannot
      raise
    rescue Exception => e # rubocop:disable Lint/RescueException
      o = { "kind" => "throw", "error" => { "kind" => short(e.class) || "Exception", "message" => text(e.message) || e.message.scrub, **family(e.class) } }
    ensure
      $stdout = console
    end
    out = captured.string
    over = out.bytesize > STDOUT_CAP
    asked = line["mutable"].map { |p| p["position"] }
    # Text changed in place (gsub!, <<) is told although nobody asked: other languages cannot do it.
    asked |= texts.filter_map { |now, was, i| i if now != was }
    mutated = asked.sort.map do |p|
      now = encode(args[p])
      { "position" => p, "value" => now }.merge(now == before[p] ? { "same" => true } : {})
    end
    { "v" => 1, **o, "stdout" => over ? "" : (text(out) || out.scrub), "mutated" => mutated }.merge(over ? { "stdoutOverflow" => true } : {})
  end

  def main(root, list_file, mode)
    @root = File.expand_path(root)
    files = JSON.parse(File.read(list_file, encoding: "UTF-8"))
    # Whatever a file prints while it loads is not a result.
    $stdout = $stderr
    load_program(root, files)
    found = functions(root, files)
    return list(found) if mode == "list"

    by = found.to_h { |f| [f.symbol, f] }
    $stdin.binmode
    $stdin.each_line do |l|
      l = l.dup.force_encoding("UTF-8")
      next if l.strip.empty?

      line = JSON.parse(l)
      f = by[line["unit"]["symbol"]] or raise Cannot, "no method #{line["unit"]["symbol"]}"
      OUT.write(JSON.generate(call(f, line)), "\n")
      OUT.flush
    end
  end
end

begin
  RewaRunner.main(*ARGV)
rescue ScriptError, StandardError => e
  warn(e.is_a?(RewaRunner::Cannot) ? e.message : "#{e.class}: #{e.message}\n#{e.backtrace&.first(3)&.join("\n")}")
  exit!(2)
end
RewaRunner::OUT.flush
# Threads and at_exit hooks of the program must not run after the last result.
exit!(0)
