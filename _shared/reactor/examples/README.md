# reactor-example

A small complete server on [reactor](..), to copy from: it answers requests, relays some to another server, and shares state between them.

[src/server.blood](src/server.blood) is all of it, and [src/server_tests.blood](src/server_tests.blood) runs it.

```sh
_tools/blood/build.sh linux-x64 example.main example-server
./example-server 8080 [UPSTREAM_PORT]
```
