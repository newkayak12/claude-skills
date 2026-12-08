# Plain Java and builds

Read the Java version from the build file first; raising it is the user's decision. JDK 25 is the latest LTS.

## Steps without Spring

1. Read the build file and config; list unknowns as `[확인 필요: ○○]`.
2. Propose the design in a few lines and get agreement before writing code.
3. Implement with constructor injection and final fields; read settings from environment variables or a properties file, secrets from environment or a secret store.
4. Test (below), run the build, and report `Build: <command> → <pass>/<total>` or `not run: <command>`.

## Testing

- Plain JUnit tests under `src/test/java`: construct the class under test yourself and pass fakes or mocks through its constructor.
- Where a real database matters, start it with Testcontainers and hand its JDBC URL, user and password to the code.

## Concurrency

- Virtual threads (final since JDK 21): one per blocking task, never pooled. Cap a scarce downstream with a `Semaphore`, not a pool size. CPU-bound work stays on a fixed platform-thread pool.

```java
try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
    var quote = executor.submit(() -> client.quote(sku));
    var stock = executor.submit(() -> client.stock(sku));
    return new Offer(quote.get(), stock.get());
}
```

- Scoped values (final in JDK 25): pass request context down a call tree instead of a `ThreadLocal`, e.g. `ScopedValue.where(TENANT, id).run(() -> handle(request));`.
- Structured concurrency is still preview: it needs preview features enabled, so use it only when the user accepts that.

## Gradle

- Run through the wrapper (`./gradlew`). Pin the compiler with a toolchain: `java { toolchain { languageVersion = JavaLanguageVersion.of(25) } }`.
- Libraries apply `java-library`: `api` only for types in the public signature, otherwise `implementation`.
- Multi-module: list modules in `settings.gradle.kts`, versions in `gradle/libs.versions.toml`, shared setup in a convention plugin.

## Maven

- Run through the wrapper (`./mvnw`). Set `<maven.compiler.release>` rather than separate source and target.
- Multi-module: a parent POM with `<modules>`; versions in `<dependencyManagement>` and `<pluginManagement>`.
