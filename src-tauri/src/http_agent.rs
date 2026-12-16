//! Every `ureq` agent of the app starts here, so none stalls on an address
//! family that does not answer.
//!
//! ureq 2 tries a host's addresses one after the other in the resolver's
//! order, and `timeout_connect` is ONE deadline for all of them, not one per
//! address. On a network that hands out IPv6 (DNS64/NAT64, say) but does not
//! route it, the system order puts the dead IPv6 first, which eats the whole
//! deadline before IPv4 is ever tried — where curl and browsers fall back
//! within 250 ms (Happy Eyeballs). ureq 2 has no hook for a parallel connect,
//! so the resolver does the part it can: IPv4 first, then the families
//! alternate. An IPv4 that has no route fails at once (`ENETUNREACH`), so an
//! IPv6-only network still reaches its IPv6 address straight after.

use std::io;
use std::net::{SocketAddr, ToSocketAddrs};

/// An `AgentBuilder` with the IPv4-first resolver. Add timeouts, user agent…
pub fn builder() -> ureq::AgentBuilder {
    ureq::AgentBuilder::new().resolver(Ipv4First)
}

#[derive(Debug, Clone, Copy)]
pub struct Ipv4First;

impl ureq::Resolver for Ipv4First {
    fn resolve(&self, netloc: &str) -> io::Result<Vec<SocketAddr>> {
        Ok(ipv4_first(netloc.to_socket_addrs()?.collect()))
    }
}

/// IPv4, IPv6, IPv4, IPv6… keeping each family's own order.
pub fn ipv4_first(addrs: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let (v4, v6): (Vec<_>, Vec<_>) = addrs.into_iter().partition(SocketAddr::is_ipv4);
    let mut out = Vec::with_capacity(v4.len() + v6.len());
    let (mut a, mut b) = (v4.into_iter(), v6.into_iter());
    loop {
        match (a.next(), b.next()) {
            (None, None) => return out,
            (x, y) => out.extend(x.into_iter().chain(y)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    fn a(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    #[test]
    fn ipv4_comes_first_and_the_families_alternate() {
        let got = ipv4_first(vec![
            a("[64:ff9b::de3:b404]:443"),
            a("[64:ff9b::de3:b405]:443"),
            a("13.227.180.4:443"),
            a("13.227.180.5:443"),
        ]);
        assert_eq!(
            got,
            vec![
                a("13.227.180.4:443"),
                a("[64:ff9b::de3:b404]:443"),
                a("13.227.180.5:443"),
                a("[64:ff9b::de3:b405]:443"),
            ]
        );
        assert_eq!(ipv4_first(vec![a("[::1]:1")]), vec![a("[::1]:1")]);
        assert!(ipv4_first(Vec::new()).is_empty());
    }

    /// The system answers a dead IPv6 first, then a working IPv4: the request
    /// must go through on IPv4 at once, not after the connect deadline.
    #[test]
    fn a_dead_ipv6_listed_first_does_not_stall_the_request() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = s.read(&mut buf);
                let _ = s.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                );
            }
        });
        // 100::/64 is the IPv6 discard prefix: nothing ever answers there.
        struct DeadV6First(u16);
        impl ureq::Resolver for DeadV6First {
            fn resolve(&self, _: &str) -> io::Result<Vec<SocketAddr>> {
                let system = vec![
                    format!("[100::1]:{}", self.0).parse().unwrap(),
                    format!("127.0.0.1:{}", self.0).parse().unwrap(),
                ];
                Ok(ipv4_first(system))
            }
        }
        let agent = ureq::AgentBuilder::new()
            .resolver(DeadV6First(port))
            .timeout_connect(Duration::from_secs(5))
            .build();
        let start = Instant::now();
        let body = agent
            .get(&format!("http://jira.test:{port}/"))
            .call()
            .expect("reaches the IPv4 listener")
            .into_string()
            .unwrap();
        assert_eq!(body, "ok");
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "{:?}",
            start.elapsed()
        );
    }
}
