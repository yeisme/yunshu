package main

import "yunshu/internal/store"

type Store = store.Store

func OpenStore(path string) (*Store, error) { return store.OpenStore(path) }
