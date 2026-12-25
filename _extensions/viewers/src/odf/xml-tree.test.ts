import { attr, descendant, descendants, parseXml, textOf } from "./xml-tree";

/* The parse every document viewer stands on. */

const parse = (source: string) => {
    const root = parseXml(source);
    if (root === undefined) {
        throw new Error(`nothing parsed`);
    }
    return root;
};

describe(`parseXml`, () => {
    it(`keys tags by namespace, not by the prefix the file happened to choose`, () => {
        // The same document written with different prefixes has to read identically; a file may bind any prefix.
        const usual = parse(`<office:body xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:text/></office:body>`);
        const odd = parse(`<x:body xmlns:x="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><x:text/></x:body>`);
        expect(usual.tag).toBe(`office:body`);
        expect(odd.tag).toBe(`office:body`);
        expect(descendant(odd, `office:text`)).toMatchObject({ tag: `office:text` });
    });

    it(`keys a tag from an unknown namespace by its URI, so it cannot collide with one in no namespace`, () => {
        // Two vendors may both bind the prefix `v`; the URI is what tells their elements apart.
        const root = parse(`<root xmlns:v="urn:vendor"><v:thing/><thing/></root>`);
        expect(root.children.filter((node) => `tag` in node).map((node) => (`tag` in node ? node.tag : ``))).toEqual([`urn:vendor:thing`, `thing`]);
    });

    it(`reads text and attributes with entities decoded, CDATA as it stands and comments left out`, () => {
        const root = parse(`<?xml version="1.0"?><!DOCTYPE html><!-- note --><p title='a &amp; b'>5 &lt; 6 &#65; &#x42;<br/><![CDATA[<i> & co]]><!-- inner --></p>`);
        expect(textOf(root)).toBe(`5 < 6 A B<i> & co`);
        expect(attr(root, `title`)).toBe(`a & b`);
    });

    it(`keeps what parsed when the file is cut off mid-document`, () => {
        // Half a spreadsheet beats an error page: an unclosed tag is closed at the end rather than thrown away.
        const root = parse(`<table><row><cell>kept</cell></row>`);
        expect(textOf(root)).toBe(`kept`);
        expect(descendants(root, `cell`)).toHaveLength(1);
    });

    it(`answers with nothing for input holding no element at all`, () => {
        expect(parseXml(`   `)).toBeUndefined();
        expect(parseXml(`<!-- just a comment -->`)).toBeUndefined();
    });
});
