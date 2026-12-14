# Order query

This Java 8 fixture has no external dependencies. Preserve the public instance method `List<String> query(String keyword)` on `OrderQueryController`. It should return all orders for blank input and perform a case-insensitive literal substring search otherwise. Keep the existing order and spelling. The faulty implementation ignores the keyword.

Compile both sources with `javac -encoding UTF-8 -d <temp-dir>` and run `java -cp <temp-dir> example.OrderQueryControllerTest`. Use a temporary classes directory outside the source tree. The main method throws on a mismatch even without JVM assertions enabled.
