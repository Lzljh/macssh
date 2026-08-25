package main

import (
	"fmt"
	"log"
	"time"

	"golang.org/x/crypto/ssh"
)

func main() {
	cfg := &ssh.ClientConfig{
		User:            "tester",
		Auth:            []ssh.AuthMethod{ssh.Password("test123")},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	}
	client, err := ssh.Dial("tcp", "127.0.0.1:2299", cfg)
	if err != nil {
		log.Fatal(err)
	}

	run := func(label, cmd string) {
		sess, err := client.NewSession()
		if err != nil {
			log.Printf("[%s] NewSession err: %v", label, err)
			return
		}
		defer sess.Close()
		out, err := sess.CombinedOutput(cmd)
		log.Printf("[%s] done err=%v out=%q", label, err, string(out))
	}

	done := make(chan struct{})
	go func() {
		run("first", "echo hello")
		run("second", "kubectl 'get' 'namespaces' '-o' 'name'")
		close(done)
	}()
	select {
	case <-done:
		fmt.Println("ALL DONE")
	case <-time.After(8 * time.Second):
		fmt.Println("HANG DETECTED")
	}
}
