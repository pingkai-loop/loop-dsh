import assert from "node:assert/strict";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createCaFetch } from "../src/ca-fetch.js";

const caPem = `-----BEGIN CERTIFICATE-----
MIICqjCCAZICCQCnK3O2QMjpfzANBgkqhkiG9w0BAQsFADAXMRUwEwYDVQQDDAxM
b29wIFRlc3QgQ0EwHhcNMjYxMjMxMDczNTQxWhcNMjcxMjMxMDczNTQxWjAXMRUw
EwYDVQQDDAxMb29wIFRlc3QgQ0EwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEK
AoIBAQCZYiu57Z001fsujR1tbkFVkdx5WPUSsa8ZGhcBBXcBajkSbUifHIXT5Qnl
oOA9IgfejZSVam6gKcnPgQFeNvV6FHYfRQybizQGJCzv00+B2IKrBEFnJBSuOs7W
VkEJjuep+SRANyGY4fgk8egExz1UE+KmVgeaiCY3G7tO3nIPYJwWs+8zfwaQH358
ieYQYUmu1UqPx8e+UAfHRdp95QLZ8q/3/reZA3v7NACsnNCjM7/VNNH7IeLL5z9+
jtI3jhTKZ8enIi6bB/UQSoNEtZjlYhThZbYcTWVhXu89Vz3vZQ1RKmUBgfDsdvM4
gFSrDEhG1MVpdYGiqAcB/sgxFBYvAgMBAAEwDQYJKoZIhvcNAQELBQADggEBAA8D
eouP6Smu9MS8jRjpl7SRorgfi30NMJTFK0HxC2bRw+AZpWjxXDlzfQUUrL71j7I/
6M6s6aZbNaMas2buw1/qiiIahmHqG89+b/PK2eFmzQ0jFeoxB4Pbgq22yUl5hLkM
0+TtDJl41XEJt/ElPis8oRID7QiXsiVdM4H5opx+CZwkbqx9e0Fd2RQM+wTroJwU
S1p0Yn3lBGWeCe2x3eZRkgggt85+l4gALozl6E7t0HBWLw+ohlADB2qg4ovUh+vG
pktVGQBofaXVV/XbxCmQCpUGXrt/IKx6hcnEA8ZV3Q3tjOjYxDibGO7e74njUrJc
BJt2M8Dd2W1513mzyNs=
-----END CERTIFICATE-----`;

const serverKeyPem = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDH/r4MhmiVbmf8
tPF+m0Aqi2dntgjVIDL+txNfeHdnFg2YveMIwTS8wsQcUhgWGgvD2WvsCDf8ABW2
NKRwYeeRtdYptKh8vxeVgF6OoqFGOh1OEd71gdtJxO2Sbo32O9SSY8rHC7ztQoK/
LqxnLVkySMVPyCu2QePkyUbFTcnxQruKdVtyCpHRcpK/MMyG6XsyKzToswFynOwG
cFBvgsiSLOXBQ0ZeEXorMdUoZuM6J2fyKw0FvykhMASIaTVuwK/5AOYNXjBtaWvo
kEclrafAXVK81isyDyXe19YlcmCtUZpr1yuc3PHj3bKgCiOSJZOYHAGkzlt2lgwA
D9SFSb3pAgMBAAECggEBAJujuc8Rgq5X/4EAZ7e5plP1rQFe/rytlEH5w4/WtkV5
OheWHusfQKVthSTtFmWM238M4xoKw1bP0hW8HgR/jLEuq35FY6HBLN9hyTSDh7KZ
Y1jwO20gI8HjCWedtcjcgu9xzcrdbafOzOVvsyeQeQvS6grOooXx/SJ9KSA/C1s+
y57fLHXk/4KXntGHnpBCPZuzTj/MBnh8F5cayfiDeWUC7jQ2Wh7c747WNobVFFMx
FrS5HiZI3j/ua97mD/RGaEbh0jineQvVCP0huXKRD1Jiz0MscB3X+dQBo+T2zmCk
IdWGCcyyUzP4t/WD9nGedpbU9Thg4xGJfJhAJi/k7wECgYEA+rfl5+zv+JoAhQ0N
nxIYLtRxh0gJLca9MdrF3J8v71hzAm7u6o4V2Cer1dtOY1A0PNttKuH5vVRgopvj
LUaUSlcE1D8knksNaW/nLE6M8Yw/FU9v1DQfTYsscNGO6MvN9WWVHASzhxy2LTqu
mJgKdCkWQmbinhhdXcjWNCQ+5xECgYEAzDVMWFbob//OAITmeOszjIZHDiKid5AI
kJVxaAqunSaXKumpd1KfdExQ6kjfD88ZViBPQt3lV4SB0tV+rd22svciKU3XBW7+
0K2NMarLNi5nxq2envqagbOxikHqYNg3Ogrd06D5qbW3o4VxKq05XmQDG0f4HD4q
J1hwmMyu2VkCgYEAnkjBheWJLtsTHuy5v8ZtrAsFTZIF8Xd59GKY7gs1+RZPLacZ
gM2JLvkEvDQDTiHRiOZDCoK153jAtYhTKT9Y2YIMk2710FWztvAl80v4IXsYTHzl
LgRmCs+lk+hJH+GjOp0SQSkaql9PCEj293FtkB5sZimMQqFBOLdVvH9xkvECgYAv
O/jPyjJzjZDhz9vbhlPjIkAXRe2ciEVi5B5aOXZQRVfcBjY7snHNncVtm7N03at3
n3uV9OuShcTdtqJZpxoWZVGSij29NQJd1Hb/UQk2HB/G9evlzAOnEqBzYXHMOtbz
ZwYOaIK3PaAfg8M8YtsNOUb6rXf3WG25shxBS7756QKBgFvMlvra8ev5aZAqVCfO
BTz4djsdCPvBvb+Jg57M1aMOrKO0nWhGHqMo4wBsrZ6SrEOYBHEMgYGOWRsoShjh
BgkxtmsHtkfMi/ZVbJFthmqzCACB7gmkFpn0SqmhHQUpR7vHy8CL9xes31CvAByZ
WSIoK5IaVeM5MaHvFvndU7W/
-----END PRIVATE KEY-----`;

const serverCertPem = `-----BEGIN CERTIFICATE-----
MIICzDCCAbSgAwIBAgIJAKWKk8g9CevwMA0GCSqGSIb3DQEBCwUAMBcxFTATBgNV
BAMMDExvb3AgVGVzdCBDQTAeFw0yNjEyMzEwNzM1NDFaFw0yNzEyMzEwNzM1NDFa
MBQxEjAQBgNVBAMMCTEyNy4wLjAuMTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCC
AQoCggEBAMf+vgyGaJVuZ/y08X6bQCqLZ2e2CNUgMv63E194d2cWDZi94wjBNLzC
xBxSGBYaC8PZa+wIN/wAFbY0pHBh55G11im0qHy/F5WAXo6ioUY6HU4R3vWB20nE
7ZJujfY71JJjyscLvO1Cgr8urGctWTJIxU/IK7ZB4+TJRsVNyfFCu4p1W3IKkdFy
kr8wzIbpezIrNOizAXKc7AZwUG+CyJIs5cFDRl4Reisx1Shm4zonZ/IrDQW/KSEw
BIhpNW7Ar/kA5g1eMG1pa+iQRyWtp8BdUrzWKzIPJd7X1iVyYK1RmmvXK5zc8ePd
sqAKI5Ilk5gcAaTOW3aWDAAP1IVJvekCAwEAAaMeMBwwGgYDVR0RBBMwEYcEfwAA
AYIJbG9jYWxob3N0MA0GCSqGSIb3DQEBCwUAA4IBAQAlcBzi6QHOk5t8UsfPs0YX
KtYL5YGdPw8q/lgKMkdw5aGO4XjJMxyeywpHL/BWKc2vPiGffWGtzj+GZSp0wQWr
601DSCsNaKXNOx7R0ymoVXPQNZ/JtKMbgT/EpikMVtPH6bJ9a4irZSWb4OT7RLHW
d0EXI4o7a7q/0GzWdqBGwiHRv+ZB5rYJzd4H9mec6GOCwyiMhAXjxq8zwBe7PhVt
5gWmkCv83touDUvdC8nfqXS31uUomJcnSbkKTv/4sUg+0QSOM4A3O7jBO8EapoWi
xBTyHcTrVlMuJyf1divLGBeiPeHuybG6uqgdlt1fTWqlEDJ42bAnjMV97mCdg7GA
-----END CERTIFICATE-----`;

test("createCaFetch trusts a configured private CA and falls back otherwise", async () => {
  const server = createHttpsServer({ key: serverKeyPem, cert: serverCertPem }, (_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ready: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as AddressInfo;
    const url = `https://127.0.0.1:${address.port}/readyz`;

    const withCa = createCaFetch(caPem, fetch);
    const okResponse = await withCa(url);
    assert.equal(okResponse.status, 200);
    assert.deepEqual(await okResponse.json(), { ready: true });

    const withoutCa = createCaFetch(undefined, fetch);
    await assert.rejects(() => withoutCa(url), /fetch failed/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("createCaFetch delegates non-HTTPS URLs to the base fetch", async () => {
  const baseFetch = async () => new Response("ok", { status: 200 });
  const withCa = createCaFetch(caPem, baseFetch as typeof fetch);
  const response = await withCa("http://127.0.0.1:1/");
  assert.equal(await response.text(), "ok");
});
