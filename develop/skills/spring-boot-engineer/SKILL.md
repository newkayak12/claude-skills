---
name: spring-boot-engineer
description: >-
  Use when building or extending Spring Boot 3.x/4.x or plain Java (JDK 21/25, virtual threads, Gradle/Maven): REST,
  Security, JPA, WebFlux, Actuator. Triggers: "Spring Boot API", "스프링 시큐리티 설정", "JPA 연동". Not for service decomposition or query tuning.
scenarios:
  - "Build a REST API with Spring Boot including security, JPA, and error handling"
  - "Configure Spring Security for JWT authentication and add caching, transaction management, and validation to our Spring Boot service"
  - "Use virtual threads in our plain Java service and fix its Gradle build"
  - "Spring Boot로 REST API를 만들어줘 — 시큐리티와 JPA 포함"
  - "JWT 인증을 위한 Spring Security 설정을 도와줘"
  - "스프링 없는 자바 프로젝트의 Maven 멀티모듈 빌드를 잡아줘"
compatibility:
  recommended: []
  optional:
    - think-tool
  remote_mcp_note: >-
    think-tool이 있으면 트랜잭션 경계 설계와 보안 설정 검토를 더 체계적으로 수행합니다.
    Claude 설정 → MCP Servers에서 remote SSE 엔드포인트를 추가하세요.
license: MIT
metadata:
  domain: backend
  output-format: code
  scope: implementation
  role: specialist
  triggers: Spring Boot, Spring Security, Spring Data JPA, Spring Cloud, WebFlux, Java REST API, Actuator, plain Java, JDK, virtual threads, Gradle, Maven
  related-skills: database-optimizer, architecture-designer, transaction-boundary-reviewer, kotlin-specialist, circuit-breaker-tuner
  version: "1.1.0"
---

## Standing Mandates

- NEVER report a feature done from reading the code. Run the project's own build and tests (`./mvnw test` or
  `./gradlew test`, whichever the repo has) and quote the pass/total line; a test you could not run is written
  `not run: <command>`. A wrong `requestMatchers` order or a missing `@Valid` compiles fine and fails only when run.
- NEVER return a JPA entity from a controller. Serialization walks lazy associations (`LazyInitializationException`
  or a hidden query per row) and exposes columns nobody chose to publish. Return a response record.
- NEVER leave an endpoint without a security test that asserts the unauthenticated and the unauthorized response as
  well as the success (a deliberately public endpoint: one test asserting it stays public). Filter-chain rules match first-to-last, so a broad matcher placed early silently decides.
- NEVER rely on `@Transactional` on a private method or a self-invoked method: the proxy is bypassed and no
  transaction starts. Put the boundary on a public method of a separate bean.
- NEVER use Boot 2.x idioms (`WebSecurityConfigurerAdapter`, `antMatchers`, `javax.*`): they were removed or moved in
  Spring Security 6 and Boot 3, so the code does not compile.
- On Boot 4 (Spring Framework 7, Security 7, Jakarta EE 11; Java 17 minimum), NEVER carry these over:
  - Jackson is 3 (`tools.jackson.*`); annotations stay `com.fasterxml.jackson.annotation`. `spring-boot-jackson2` is a
    deprecated stop-gap, not the default.
  - `@MockBean`/`@SpyBean` are removed: use `@MockitoBean`/`@MockitoSpyBean`.
- Missing facts (Boot and Java version, database, token issuer, who may call what) are read from `pom.xml` /
  `build.gradle` / `application*.yml` first; the rest is `[확인 필요: ○○]` (an unreadable Boot version is asked for:
  Process, Version notes). Never invent an issuer URI, a secret or a role name, and never commit a secret.
- Goal: every endpoint has `@Valid` input, a security rule and a test; the build is green with the output quoted; the
  closing tally recounts to the controller files.

# Spring Boot Engineer

**Not for** service decomposition (`develop:architecture-designer`), slow JPA queries or indexes
(`develop:database-optimizer`), transaction-scope analysis of existing code (`develop:transaction-boundary-reviewer`),
Kotlin idioms (`develop:kotlin-specialist`), or an exploit audit (`develop:security-auditor`).

## Process

Plain Java (no Spring): follow `references/java.md` instead of steps 1-7, the Output Template and
`references/testing.md`. Of the mandates, only the build-and-test run and the missing-facts/secrets rule apply.

1. **Analyze** — read the build file and config; pin API contracts, data model, security needs; list `[확인 필요]`.
   On a Spring Boot project, pick and read the version file (Version notes, below) before step 2.
2. **Design** — persistence, remote-call and security approach in a few lines; get agreement before writing code.
3. **Implement** — layers with constructor injection (final fields; no field `@Autowired`); `@ConfigurationProperties`
   for settings; secrets from environment or a secret store.
4. **Secure** — authentication, resource-server rules, method-level checks, CORS (`references/security.md`).
5. **Test** — slice tests, Testcontainers where a real database matters, security tests (`references/testing.md`).
   Run the build; read the result.
6. **Operate** — Actuator health endpoints on; with the app running, `/actuator/health` reports `UP`.
7. **Recount** — count controllers' endpoints, those with `@Valid` bodies, a security rule, and a test; fix the tally if
   it differs.

### Version notes (Spring Boot projects only; plain Java has no version step)

Read the Spring Boot version the project declares in `build.gradle`, `build.gradle.kts` or `pom.xml`, then open
exactly one file under `references/versions/`, or none. Read it whole, never a truncated excerpt such as `head`.
Never open a second one.

| Declared | Open | Say |
|---|---|---|
| 3.5.x | `references/versions/3.5.md` | nothing extra |
| 4.0.x | `references/versions/4.0.md` | nothing extra |
| 4.1.x | `references/versions/4.0.md` | there is no 4.1 file: 4.1 changes are not covered |
| 4.2.x | `references/versions/4.2.md` | nothing extra |
| below 3.5 (e.g. 3.3.x) | none | there are no version notes below 3.5 |
| unreadable | none until answered | ask which Boot version the project uses |

- Another minor opens the nearest lower file of the same major, and you say which file you opened.
- A major with no file (e.g. 5.x) gets none; say so.
- A version that is not a literal there is followed inside the project (`gradle/libs.versions.toml`,
  `gradle.properties`, parent POM, BOM property); ask only if it is still unresolved.
- Patch and qualifier are ignored: `4.2.0-SNAPSHOT` is 4.2.
- Modules that differ: the version of the module being worked on decides.
- A request to upgrade still opens the file for the declared version.

## Output Template

```
## <feature>

1. Entity; request/response records with validation annotations
2. Repository interface
3. Service: constructor injection, @Transactional (writes) / readOnly = true (reads)
4. Controller: @Valid input, response records, @RestControllerAdvice
5. Tests: @WebMvcTest / @DataJpaTest, security cases

Open: [확인 필요: ○○] ...

Endpoints <n> · @Valid <v> · security rule <s> · security test <t>
Build: <command> → <pass>/<total> | not run: <command>
```

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Scaffolds layered code, security rules, JPA queries | Provide domain requirements and the data model |
| Writes transaction boundaries and test slices | Run the full suite and fix environment failures |
| Sets up Actuator and health indicators | Connect your monitoring and issuer/secret store |

## Reference Guide

| Need | Read | Covers |
|------|------|--------|
| Boot version differences | `references/versions/` (only the one file Version notes picks) | APIs, properties, starters, defaults on 3.5 / 4.0 / 4.2 |
| Worked example | `references/example-book.md` | Entity to controller for one resource |
| Controllers and API errors | `references/web.md` | DTOs, validation, problem details, outbound clients, CORS |
| Persistence | `references/data.md` | Entity mapping, repositories, fetching, transactions, migrations |
| Authentication and authorization | `references/security.md` | Filter chain, resource server, method rules |
| Distributed deployment | `references/cloud.md` | Config, discovery, gateway, resilience, probes, packaging |
| Tests | `references/testing.md` | Slices, Testcontainers, security tests |
| Plain Java, builds | `references/java.md` | Virtual threads, scoped values, Gradle/Maven |

## Related Skills

- `develop:architecture-designer` — architecture decisions before implementation
- `develop:database-optimizer` — JPA query performance and index tuning
- `develop:transaction-boundary-reviewer` — `@Transactional` boundary analysis
- `develop:kotlin-specialist` — Kotlin-idiomatic Spring services
- `develop:security-auditor` — exploitability audit of the finished service
- `develop:circuit-breaker-tuner` — breaker, bulkhead and fallback settings for a slow downstream
